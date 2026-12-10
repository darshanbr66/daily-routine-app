const crypto = require("node:crypto");
const os = require("node:os");

const SplitJobLease = require("../../models/split/SplitJobLease");

/**
 * Fenced worker leases (phase-4 plan §4.6, S2).
 *
 *   owner    `<hostname>:<pid>:<random 64-bit hex>`, fixed per process
 *   time     the database server's clock ($$NOW) for every comparison and
 *            expiry — process clocks are never used
 *   acquire  atomic upsert that succeeds only when the lease is missing or
 *            expired; increments `fence`. A duplicate-key error on the
 *            upsert means another worker won: give up.
 *   renew    conditional on { owner, fence, not expired }; a failed renewal
 *            means the lease is lost and the run must stop
 *   fence    `fenceWrite(session, lease)` is the FIRST operation of every
 *            transaction a run commits: a write to the lease document
 *            conditional on owner, fence and expiry. A takeover also writes
 *            the lease document, so the two conflict inside MongoDB and a
 *            worker that lost its lease can never commit.
 *   release  sets expiresAt = $$NOW (owner/fence filter); fence stays.
 */
const LEASE_MS = 120 * 1000;
const RENEW_MS = 30 * 1000;

const OWNER = `${os.hostname()}:${process.pid}:${crypto.randomBytes(8).toString("hex")}`;

const reconcileLeaseId = (groupId) => `reconcile:${String(groupId)}`;

const isDuplicateKey = (error) => Boolean(error) && (error.code === 11000 || /E11000/.test(String(error.message)));

/**
 * Atomic acquire. The plan's form (§4.6) puts `$expr` in an upsert filter,
 * which MongoDB refuses (code 224), so the expiry test moves into the
 * update pipeline: one findOneAndUpdate on { _id } (upsert) that takes the
 * lease over ONLY when it is missing or expired by $$NOW, and otherwise
 * leaves every field unchanged. A random per-attempt token tells the
 * caller whether this attempt took it (an unexpired lease held by the same
 * owner is NOT re-acquired). Two concurrent first-time upserts → one
 * duplicate-key error → that caller gives up, as the plan specifies.
 *
 * @returns {{ id, owner, fence } | null}  null when someone else holds it
 */
const acquire = async (id, { owner = OWNER, leaseMs = LEASE_MS } = {}) => {
  const token = crypto.randomBytes(12).toString("hex");
  const take = (value, keep) => ({ $cond: ["$$take", value, keep] });
  try {
    const doc = await SplitJobLease.collection.findOneAndUpdate(
      { _id: id },
      [
        {
          $replaceWith: {
            $let: {
              vars: { take: { $or: [{ $eq: [{ $type: "$expiresAt" }, "missing"] }, { $lte: ["$expiresAt", "$$NOW"] }] } },
              in: {
                _id: "$_id",
                owner: take(owner, "$owner"),
                fence: take({ $add: [{ $ifNull: ["$fence", 0] }, 1] }, "$fence"),
                expiresAt: take({ $add: ["$$NOW", leaseMs] }, "$expiresAt"),
                acquiredAt: take("$$NOW", "$acquiredAt"),
                renewedAt: take(null, { $ifNull: ["$renewedAt", null] }),
                token: take(token, "$token"),
              },
            },
          },
        },
      ],
      { upsert: true, returnDocument: "after", includeResultMetadata: false }
    );
    if (!doc || doc.token !== token) return null;
    return { id, owner, fence: doc.fence };
  } catch (error) {
    if (isDuplicateKey(error)) return null; // another worker created it first
    throw error;
  }
};

const holderFilter = (lease) => ({ _id: lease.id, owner: lease.owner, fence: lease.fence, $expr: { $gt: ["$expiresAt", "$$NOW"] } });

/** Extends a held lease. @returns true while the lease is still ours. */
const renew = async (lease, { leaseMs = LEASE_MS } = {}) => {
  const result = await SplitJobLease.collection.updateOne(holderFilter(lease), [
    { $set: { expiresAt: { $add: ["$$NOW", leaseMs] }, renewedAt: "$$NOW" } },
  ]);
  return result.matchedCount === 1;
};

/**
 * The fence: first operation of a run's transaction. @returns true when
 * the lease is still held (the caller must abort otherwise).
 */
const fenceWrite = async (session, lease) => {
  const result = await SplitJobLease.collection.updateOne(holderFilter(lease), [{ $set: { renewedAt: "$$NOW" } }], { session });
  return result.matchedCount === 1;
};

/** Gives the lease up early (keeps the fence). */
const release = async (lease) => {
  await SplitJobLease.collection.updateOne({ _id: lease.id, owner: lease.owner, fence: lease.fence }, [{ $set: { expiresAt: "$$NOW" } }]);
};

module.exports = { acquire, renew, fenceWrite, release, reconcileLeaseId, OWNER, LEASE_MS, RENEW_MS };
