const mongoose = require("mongoose");

const SplitLedgerEntry = require("../../models/split/SplitLedgerEntry");
const access = require("./access.service");
const lockService = require("./lock.service");
const { LOCKED_MESSAGE } = require("./groupGate");

/**
 * Verified balances for group responses (ADR-005: the ledger is the
 * truth, the cache is never authoritative).
 *
 * Every balance a group response shows is computed from the ledger and
 * cross-checked with the cached `members[].balanceMinor`:
 *   - both agree → { balanceMinor: <ledger value>, balanceStatus: "verified" }
 *   - they differ → no figure at all (balanceMinor: null,
 *     balanceStatus: "unverified"), the drift is logged and the group is
 *     locked (FL-1, reason "cache_drift"), exactly as the leave/remove
 *     guards do. Nothing incorrect is ever presented as valid.
 *
 * Consistency without a transaction: the group document is read first
 * and its `ledgerSeq` S is the snapshot point. Ledger entries are only
 * written together with the group's ledgerSeq/cache in one transaction,
 * so every entry with sequence ≤ S is committed and visible, and entries
 * committed later (sequence > S) are excluded. A concurrent write can
 * therefore never cause a false "unverified".
 *
 * Cost: the group view sums its group's entries up to S (index
 * { group, sequence }); the groups list sums only the viewer's postings
 * (index { group, postings.member, sequence }) for all groups in ONE
 * aggregation.
 */
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const key = (groupId, memberId) => `${groupId}:${memberId}`;

const toSafe = (value) => {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
};

/** Ledger balance of every member of one group as of group.ledgerSeq → Map(memberId → minor). */
const groupLedger = async (group) => {
  const seq = group.ledgerSeq || 0;
  if (seq === 0) return new Map();
  const rows = await SplitLedgerEntry.aggregate([
    { $match: { group: oid(group._id), sequence: { $lte: seq } } },
    { $unwind: "$postings" },
    { $group: { _id: "$postings.member", balance: { $sum: "$postings.deltaMinor" } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), toSafe(row.balance)]));
};

/** One viewer member per group → Map(key(group, member) → minor), one aggregation. */
const viewerLedger = async (pairs) => {
  const withEntries = pairs.filter((p) => (p.group.ledgerSeq || 0) > 0);
  if (withEntries.length === 0) return new Map();
  const memberIds = withEntries.map((p) => oid(p.member._id));
  const rows = await SplitLedgerEntry.aggregate([
    {
      $match: {
        $or: withEntries.map((p) => ({
          group: oid(p.group._id),
          "postings.member": oid(p.member._id),
          sequence: { $lte: p.group.ledgerSeq },
        })),
      },
    },
    { $unwind: "$postings" },
    { $match: { "postings.member": { $in: memberIds } } },
    { $group: { _id: { group: "$group", member: "$postings.member" }, balance: { $sum: "$postings.deltaMinor" } } },
  ]);
  return new Map(rows.map((row) => [key(row._id.group, row._id.member), toSafe(row.balance)]));
};

const reportDrift = async (group) => {
  console.error(`[split] CACHE_DRIFT group=${group._id} (found while reading balances)`);
  try {
    await lockService.lockGroup(group._id, { reason: "cache_drift", lockedBy: "system" });
  } catch (error) {
    console.error("[split] could not lock group after cache drift:", error.message);
  }
};

const cached = (member) => member.balanceMinor || 0;

/**
 * Verified balances of one group: { verified, byMember: Map(memberId → minor) }.
 * When any member's cache disagrees, `verified` is false (and the group is locked).
 */
const verifyGroup = async (group) => {
  const ledger = await groupLedger(group);
  let verified = true;
  for (const member of group.members) {
    const value = ledger.get(String(member._id));
    const fromLedger = value === undefined ? 0 : value;
    if (fromLedger === null || fromLedger !== cached(member)) verified = false;
  }
  for (const memberId of ledger.keys()) {
    if (!group.members.some((m) => String(m._id) === memberId)) verified = false; // posting to a non-member
  }
  if (!verified) await reportDrift(group);
  return { verified, byMember: ledger };
};

const VERIFIED = "verified";
const UNVERIFIED = "unverified";

/** Replaces every balance in a group view with its verified value (or null). */
const applyToGroupView = (view, { verified, byMember }) => {
  const valueOf = (memberId) => (verified ? byMember.get(memberId) || 0 : null);
  const status = verified ? VERIFIED : UNVERIFIED;
  const out = { ...view, balanceStatus: status };
  if (!verified) out.financialLock = { locked: true, message: LOCKED_MESSAGE }; // locked just now
  if (view.me) out.me = { ...view.me, balanceMinor: valueOf(view.me.memberId), balanceStatus: status };
  if (Array.isArray(view.members) && view.access === "active") {
    out.members = view.members.map((m) => ({ ...m, balanceMinor: valueOf(m.id) }));
  }
  return out;
};

/** Group view with verified balances (active or former viewer). */
const verifiedGroupView = async (group, resolved) => applyToGroupView(access.groupView(group, resolved), await verifyGroup(group));

/** "My groups" cards with the viewer's verified balance; one ledger aggregation for all of them. */
const verifiedSummaries = async (entries) => {
  const ledger = await viewerLedger(entries.map(({ group, resolved }) => ({ group, member: resolved.member })));
  const out = [];
  for (const { group, resolved } of entries) {
    const value = ledger.get(key(group._id, resolved.member._id));
    const fromLedger = value === undefined ? 0 : value;
    const verified = fromLedger !== null && fromLedger === cached(resolved.member);
    if (!verified) await reportDrift(group);
    out.push({
      ...access.summaryView(group, resolved),
      myBalanceMinor: verified ? fromLedger : null,
      ...(verified ? {} : { financialLock: { locked: true, message: LOCKED_MESSAGE } }),
      balanceStatus: verified ? VERIFIED : UNVERIFIED,
    });
  }
  return out;
};

module.exports = { verifiedGroupView, verifiedSummaries, verifyGroup, VERIFIED, UNVERIFIED };
