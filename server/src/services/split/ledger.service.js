const mongoose = require("mongoose");

const SplitGroup = require("../../models/split/SplitGroup");
const SplitLedgerEntry = require("../../models/split/SplitLedgerEntry");
const SplitLedgerCheckpoint = require("../../models/split/SplitLedgerCheckpoint");
const SplitReconciliationReport = require("../../models/split/SplitReconciliationReport");
const { invariantError } = require("../../utils/split/SplitError");
const engine = require("./engine");
const { checkpointProblems } = require("./checkpoint");

/**
 * The ONLY writer of ledger entries and of the members' cached
 * `balanceMinor` (financial rules §10, ADR-005). Always called inside
 * runFinanceTransaction, after the group gate has reserved the sequence
 * numbers (`ledgerEntries: n` → group.ledgerSeq is the LAST reserved one).
 *
 * Each entry is checked (N-1, N-2, safe integers) before insert; the
 * cache is updated with $inc in the same transaction and then checked to
 * still add up to zero. Any failure is an invariant error flagged
 * `ledgerInvariant`, so the caller locks the group after the abort.
 *
 * Write-path integrity checks (phase-4 plan §5, P13, R1; Step 4.4), in the
 * same transaction, BEFORE anything is inserted, with `first` = the first
 * sequence number reserved by the gate:
 *   A count    countDocuments({ group, sequence < first }) = first − 1
 *              (whole range; index only) — a missing or extra entry fails
 *   B beyond   no entry with sequence ≥ first
 *   C members  for each member the new entries touch:
 *              checkpoint.balance(m) + Σ postings(m) with sequence in
 *              (checkpoint.sequence, first) = cache(m), using the group's
 *              latest checkpoint BY SEQUENCE (never by date), which must lie
 *              below `first`, after verifying its content, balancesHash and
 *              the clean report it is linked to (services/split/checkpoint.js).
 *              No checkpoint → the full member sum from sequence 1. An
 *              invalid checkpoint (or one at/beyond `first`) is never used
 *              and never skipped: the check fails. A touched member's
 *              posting that isn't a safe integer fails it too.
 *   D zero sum Σ cache = 0 after the update (existing, unchanged)
 * Exact BigInt arithmetic; any non-safe value fails. A failure of A, B or
 * C aborts the transaction (nothing is inserted, no cache, no expense, no
 * idempotency result) and the caller locks the group: "cache_drift" when
 * only C failed for a cache mismatch, otherwise "reconciliation_failed"
 * (P6). The error carries no amounts, ids or check names.
 */
const oid = (id) => new mongoose.Types.ObjectId(String(id));

const ledgerInvariant = (message) => {
  const error = invariantError(message);
  error.ledgerInvariant = true;
  return error;
};

let failNextAppend = null;

/**
 * Test hook (NODE_ENV=test only): the next append fails AFTER inserting its
 * entries — "error" throws a plain error, "invariant" a ledger invariant
 * (which locks the group) — to prove the whole write rolls back.
 */
const failNextAppendForTest = (mode = "error") => {
  if (process.env.NODE_ENV !== "test") throw new Error("Test hook is only available in tests.");
  failNextAppend = mode;
};

/* ------------------------------------------------------------------ */
/* write-path integrity checks (exported separately for the benchmark) */
/* ------------------------------------------------------------------ */

/** A: exactly first − 1 entries before `first`. */
const countCheck = async (session, groupId, first) => {
  const count = await SplitLedgerEntry.countDocuments({ group: groupId, sequence: { $lt: first } }).session(session);
  return count === first - 1;
};

/** B: nothing at or after `first`. */
const beyondCheck = async (session, groupId, first) => {
  const found = await SplitLedgerEntry.findOne({ group: groupId, sequence: { $gte: first } }, { _id: 1 }).session(session).lean();
  return found === null;
};

/**
 * The group's latest checkpoint BY SEQUENCE (never by date), verified with
 * its report. It must lie below `first`: the previous ledgerSeq is
 * first − 1 and a checkpoint is only ever created at the group's exact
 * ledgerSeq, so one at or beyond `first` can't be legitimate — it is a
 * problem (fail closed), not something to skip over. Same index
 * ({ group, sequence }) and cost as "latest below first".
 */
const loadCheckpoint = async (session, groupId, first) => {
  const checkpoint = await SplitLedgerCheckpoint.findOne({ group: groupId }).sort({ sequence: -1 }).session(session).lean();
  if (!checkpoint) return { checkpoint: null, problems: [] };
  if (!(Number.isSafeInteger(checkpoint.sequence) && checkpoint.sequence < first)) return { checkpoint, problems: ["checkpoint at or beyond the next sequence"] };
  const report = checkpoint.reportId ? await SplitReconciliationReport.findById(checkpoint.reportId).session(session).lean() : null;
  return { checkpoint, problems: checkpointProblems(checkpoint, report, groupId) };
};

/**
 * Σ postings per member (BigInt) for entries with sequence in (after, before).
 * Any posting of a touched member that isn't a safe integer, and any
 * unsafe total, → null (fails the check): fractional or oversized values
 * must never cancel out into a plausible sum.
 */
/** 1 for a posting amount that isn't a safe integer (any BSON type), else 0 — never throws on bad types. */
const UNSAFE_POSTING = {
  $cond: [
    { $in: [{ $type: "$postings.deltaMinor" }, ["int", "long", "double"]] },
    {
      $cond: [
        { $and: [{ $eq: [{ $mod: ["$postings.deltaMinor", 1] }, 0] }, { $lte: [{ $abs: "$postings.deltaMinor" }, Number.MAX_SAFE_INTEGER] }] },
        0,
        1,
      ],
    },
    1,
  ],
};

/**
 * The check-C aggregation (also used by the benchmark's explain). The
 * member filter in the FIRST stage lets the { group, postings.member,
 * sequence } index serve the range, so only entries that touch these
 * members are read.
 */
const memberSumPipeline = (groupId, after, before, memberIds) => {
  const members = memberIds.map(oid);
  return [
    { $match: { group: groupId, "postings.member": { $in: members }, sequence: { $gt: after, $lt: before } } },
    { $unwind: "$postings" },
    { $match: { "postings.member": { $in: members } } },
    { $group: { _id: "$postings.member", total: { $sum: "$postings.deltaMinor" }, unsafe: { $sum: UNSAFE_POSTING } } },
  ];
};

const memberSums = async (session, groupId, after, before, memberIds) => {
  const rows = await SplitLedgerEntry.aggregate(memberSumPipeline(groupId, after, before, memberIds)).session(session);
  const sums = new Map();
  for (const row of rows) {
    if (row.unsafe !== 0 || !Number.isSafeInteger(row.total)) return null;
    sums.set(String(row._id), BigInt(row.total));
  }
  return sums;
};

/**
 * C: checkpoint-relative member check.
 * @returns { ok, checkpointInvalid, ledgerInvalid? } — only a plain cache mismatch is cache drift
 */
const memberCheck = async (session, group, first, memberIds) => {
  const { checkpoint, problems } = await loadCheckpoint(session, group._id, first);
  if (problems.length > 0) return { ok: false, checkpointInvalid: true };
  const base = new Map();
  if (checkpoint) for (const row of checkpoint.balances) base.set(String(row.member), BigInt(row.balanceMinor));
  const sums = await memberSums(session, group._id, checkpoint ? checkpoint.sequence : 0, first, memberIds);
  // a non-safe-integer posting is ledger corruption, not cache drift (P6)
  if (!sums) return { ok: false, checkpointInvalid: false, ledgerInvalid: true };
  const cached = new Map(group.members.map((m) => [String(m._id), m.balanceMinor]));
  for (const id of memberIds) {
    const cache = cached.get(id);
    if (!Number.isSafeInteger(cache)) return { ok: false, checkpointInvalid: false };
    if ((base.get(id) || 0n) + (sums.get(id) || 0n) !== BigInt(cache)) return { ok: false, checkpointInvalid: false };
  }
  return { ok: true, checkpointInvalid: false };
};

/** Runs A, B and C; throws a locking integrity error when any fails. */
const verifyBeforeAppend = async (session, group, first, memberIds) => {
  const countOk = await countCheck(session, group._id, first);
  const beyondOk = await beyondCheck(session, group._id, first);
  const member = await memberCheck(session, group, first, memberIds);
  if (countOk && beyondOk && member.ok) return;
  const failed = [!countOk && "count", !beyondOk && "beyond", !member.ok && (member.checkpointInvalid ? "checkpoint" : member.ledgerInvalid ? "postings" : "member")].filter(Boolean);
  const reason = failed.length === 1 && failed[0] === "member" ? "cache_drift" : "reconciliation_failed";
  console.error(`[split] LEDGER_INTEGRITY_CHECK_FAILED group=${group._id} first=${first} checks=${failed.join(",")} lock=${reason}`);
  const error = ledgerInvariant("Ledger integrity check failed before append.");
  error.integrityLock = reason;
  throw error;
};

const toDocPostings = (postings) => postings.map((p) => ({ member: oid(p.memberId), deltaMinor: p.deltaMinor }));
const toDocEdges = (edges) => edges.map((e) => ({ from: oid(e.from), to: oid(e.to), amountMinor: e.amountMinor }));
const fromDocPostings = (postings) => postings.map((p) => ({ memberId: String(p.member), deltaMinor: p.deltaMinor }));
const fromDocEdges = (edges) => edges.map((e) => ({ from: String(e.from), to: String(e.to), amountMinor: e.amountMinor }));

/**
 * Builds (does not insert) an `expense` entry from the engine's nets.
 */
const expenseEntry = ({ expenseId, version, nets }) => {
  let entry;
  try {
    entry = engine.entryFromNets(nets.map((row) => ({ memberId: row.memberId, netMinor: row.netMinor })));
  } catch (error) {
    throw ledgerInvariant(error.message);
  }
  return { kind: "expense", source: { type: "expense", id: oid(expenseId), version }, reverses: null, ...entry };
};

/**
 * Builds (does not insert) a recovery `correction` entry (financial rules
 * §11.8; Step 4.6): balanced postings, edges from the engine, source =
 * the recovery action and the entry's 1-based index within it.
 */
const correctionEntry = ({ actionId, index, postings }) => {
  let entry;
  try {
    entry = engine.entryFromNets(postings.map((p) => ({ memberId: p.memberId, netMinor: p.deltaMinor })));
  } catch (error) {
    throw ledgerInvariant(error.message);
  }
  return { kind: "correction", source: { type: "recovery", id: oid(actionId), version: index }, reverses: null, ...entry };
};

/**
 * Builds (does not insert) the ledger entry of a CONFIRMED settlement
 * (financial rules §5.3; Phase 5): ledger payer P +x, ledger receiver R −x,
 * edge R → P. Kind by settlement kind (payment → settlement, waiver →
 * waiver, reversal → settlement_reversal); a reversal's entry names the
 * original settlement's ledger entry in `reverses`.
 */
const SETTLEMENT_ENTRY_KIND = Object.freeze({ payment: "settlement", waiver: "waiver", reversal: "settlement_reversal" });
const settlementEntry = ({ settlement, reversesEntry = null }) => {
  const kind = SETTLEMENT_ENTRY_KIND[settlement.kind];
  if (!kind) throw ledgerInvariant(`Unknown settlement kind ${settlement.kind}.`);
  if ((kind === "settlement_reversal") !== Boolean(reversesEntry)) throw ledgerInvariant("Only a settlement reversal names the entry it reverses.");
  const x = settlement.amountMinor;
  if (!Number.isSafeInteger(x) || x <= 0) throw ledgerInvariant("Settlement amount must be a positive safe integer.");
  const payer = String(settlement.payer);
  const receiver = String(settlement.receiver);
  if (payer === receiver) throw ledgerInvariant("Settlement payer and receiver must differ.");
  return {
    kind,
    source: { type: "settlement", id: oid(settlement._id), version: 1 },
    reverses: reversesEntry ? oid(reversesEntry) : null,
    postings: [
      { memberId: payer, deltaMinor: x },
      { memberId: receiver, deltaMinor: -x },
    ],
    edges: [{ from: receiver, to: payer, amountMinor: x }],
  };
};

/** Builds the exact reversal of a stored entry. */
const reversalOf = (stored) => {
  let negated;
  try {
    negated = engine.negateEntry({ postings: fromDocPostings(stored.postings), edges: fromDocEdges(stored.edges) });
  } catch (error) {
    throw ledgerInvariant(`Stored entry ${stored._id} is inconsistent: ${error.message}`);
  }
  const kind = stored.kind === "expense" ? "expense_reversal" : null;
  if (!kind) throw ledgerInvariant(`Entries of kind ${stored.kind} can't be reversed here.`);
  return { kind, source: { ...stored.source }, reverses: stored._id, ...negated };
};

/**
 * The exact documents `append` inserts (also used by the recovery tooling
 * to predict a post-recovery reconciliation, Step 4.6). An entry may carry
 * a preset `_id` (recovery: deterministic ids); otherwise one is generated.
 */
const buildDocs = (group, entries, first, actorUser) => {
  const memberIds = new Set(group.members.map((m) => String(m._id)));
  return entries.map((entry, index) => {
    for (const posting of entry.postings) {
      if (!memberIds.has(posting.memberId)) throw ledgerInvariant("A posting refers to a member outside the group.");
    }
    try {
      engine.assertEdgesMatchPostings(entry.postings, entry.edges);
    } catch (error) {
      throw ledgerInvariant(error.message);
    }
    return {
      _id: entry._id ? oid(entry._id) : new mongoose.Types.ObjectId(),
      group: group._id,
      sequence: first + index,
      kind: entry.kind,
      source: entry.source,
      reverses: entry.reverses || null,
      postings: toDocPostings(entry.postings),
      edges: toDocEdges(entry.edges),
      currency: group.currency,
      actorUser: actorUser || null,
    };
  });
};

/**
 * Appends `entries` (built by expenseEntry / reversalOf / correctionEntry) with the
 * sequence numbers reserved by the gate and applies the cache deltas.
 *
 * @param group  the group document returned by the gate (after $inc)
 * @returns the inserted entries (in order)
 */
const append = async (session, group, entries, actorUser) => {
  const last = group.ledgerSeq;
  const first = last - entries.length + 1;
  if (entries.length === 0 || first < 1) throw ledgerInvariant("Ledger sequence reservation mismatch.");

  const touched = [...new Set(entries.flatMap((entry) => entry.postings.map((p) => p.memberId)))].sort();
  const docs = buildDocs(group, entries, first, actorUser);
  await verifyBeforeAppend(session, group, first, touched);
  await SplitLedgerEntry.insertMany(docs, { session, ordered: true });
  if (failNextAppend) {
    const mode = failNextAppend;
    failNextAppend = null;
    if (mode === "invariant") throw ledgerInvariant("Injected ledger invariant failure (test hook).");
    throw new Error("Injected ledger failure (test hook).");
  }

  // cache: one $inc per member with a non-zero total change
  const deltas = new Map();
  for (const entry of entries) {
    for (const posting of entry.postings) {
      deltas.set(posting.memberId, (deltas.get(posting.memberId) || 0n) + BigInt(posting.deltaMinor));
    }
  }
  const changes = [...deltas.entries()].filter(([, delta]) => delta !== 0n);
  if (changes.length > 0) {
    const inc = {};
    const arrayFilters = [];
    changes.forEach(([memberId, delta], index) => {
      const value = Number(delta);
      if (!Number.isSafeInteger(value)) throw ledgerInvariant("Balance change outside the safe integer range.");
      inc[`members.$[m${index}].balanceMinor`] = value;
      arrayFilters.push({ [`m${index}._id`]: oid(memberId) });
    });
    await SplitGroup.updateOne({ _id: group._id }, { $inc: inc }, { session, arrayFilters });
  }
  await assertCacheSumsToZero(session, group._id);
  return docs;
};

const assertCacheSumsToZero = async (session, groupId) => {
  const fresh = await SplitGroup.findById(groupId, { members: 1 }, { session }).lean();
  let total = 0n;
  for (const member of fresh.members) {
    if (!Number.isSafeInteger(member.balanceMinor)) throw ledgerInvariant("A cached balance is not a safe integer.");
    total += BigInt(member.balanceMinor);
  }
  if (total !== 0n) throw ledgerInvariant("Cached balances do not add up to zero.");
};

// Phase 4 (P4): the unbounded, unverified `balancesView` was removed; expense
// responses use balance.service.expenseBalancesBlock (sequence-bounded,
// cache-verified, redacted while locked).

module.exports = {
  settlementEntry,
  SETTLEMENT_ENTRY_KIND,
  expenseEntry,
  reversalOf,
  correctionEntry,
  buildDocs,
  append,
  ledgerInvariant,
  failNextAppendForTest,
  // write-path integrity checks (Step 4.4; exported for tests and the benchmark)
  countCheck,
  beyondCheck,
  loadCheckpoint,
  memberSums,
  memberSumPipeline,
  memberCheck,
  verifyBeforeAppend,
};
