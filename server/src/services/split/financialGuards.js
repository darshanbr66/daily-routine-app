const mongoose = require("mongoose");

const { SplitError, invariantError } = require("../../utils/split/SplitError");

/**
 * In-transaction financial guards for leave / remove / delete
 * (financial rules SL-9, CC-8, §9 #11; backend architecture §6.4).
 *
 * The ledger (Phase 3) and settlements (Phase 5) don't exist yet, but the
 * guards already read their collections with the transaction's session,
 * so they hold from the moment those phases write data:
 *   - Σ ledger postings for the member (the truth) must be exactly 0,
 *   - the cached balance must agree with the ledger (else cache drift:
 *     the caller locks the group and answers 423),
 *   - no pending settlement may involve the member.
 * Reading a collection that doesn't exist yet returns nothing.
 */
const LEDGER = "split_ledger_entries";
const SETTLEMENTS = "split_settlements";

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const collection = (name) => mongoose.connection.collection(name);

const toSafe = (value) => {
  const big = BigInt(value);
  if (big > MAX_SAFE || big < -MAX_SAFE) throw invariantError("Ledger balance is outside the safe integer range.");
  return Number(big);
};

/** Ledger balance per member id (string) for one group, read in the session. */
const ledgerBalances = async (groupId, session) => {
  const rows = await collection(LEDGER)
    .aggregate(
      [
        { $match: { group: new mongoose.Types.ObjectId(String(groupId)) } },
        { $unwind: "$postings" },
        { $group: { _id: "$postings.member", balance: { $sum: "$postings.deltaMinor" } } },
      ],
      { session }
    )
    .toArray();
  return new Map(rows.map((row) => [String(row._id), toSafe(row.balance)]));
};

class CacheDriftError extends SplitError {
  constructor(details) {
    super(423, "GROUP_LOCKED", "Balances are being verified. Changes are paused.", details);
    this.cacheDrift = true;
  }
}

const pendingSettlementFilter = (groupId, memberIds) => {
  const ids = memberIds.map((id) => new mongoose.Types.ObjectId(String(id)));
  const filter = { group: new mongoose.Types.ObjectId(String(groupId)), status: "pending" };
  if (ids.length > 0) {
    filter.$or = [
      { payer: { $in: ids } },
      { receiver: { $in: ids } },
      { confirmerMember: { $in: ids } },
      { recordedByMember: { $in: ids } },
      { requestedBy: { $in: ids } },
    ];
  }
  return filter;
};

/** Throws unless the member's ledger balance is 0, the cache agrees and nothing is pending. */
const assertMemberCanExit = async (group, member, session) => {
  const balances = await ledgerBalances(group._id, session);
  const ledger = balances.get(String(member._id)) || 0;
  const cached = member.balanceMinor || 0;
  if (ledger !== cached) {
    console.error(`[split] CACHE_DRIFT group=${group._id}`);
    throw new CacheDriftError({ reason: "Balances are being verified. Changes are paused." });
  }
  if (ledger !== 0) {
    throw new SplitError(409, "MEMBER_HAS_BALANCE", "This member's balance must be settled to exactly ₹0.00 first.", {
      memberId: String(member._id),
      balanceMinor: ledger,
      currency: group.currency,
    });
  }
  const pending = await collection(SETTLEMENTS).findOne(pendingSettlementFilter(group._id, [member._id]), {
    session,
    projection: { _id: 1 },
  });
  if (pending) {
    throw new SplitError(
      409,
      "MEMBER_HAS_PENDING_SETTLEMENTS",
      "This member has a pending settlement. It must be confirmed, rejected or cancelled first.",
      { memberId: String(member._id) }
    );
  }
};

/** Group deletion: every ledger balance and cache is 0 and nothing is pending. */
const assertGroupCanBeDeleted = async (group, session) => {
  const balances = await ledgerBalances(group._id, session);
  for (const member of group.members) {
    const ledger = balances.get(String(member._id)) || 0;
    if (ledger !== (member.balanceMinor || 0)) {
      console.error(`[split] CACHE_DRIFT group=${group._id}`);
      throw new CacheDriftError({ reason: "Balances are being verified. Changes are paused." });
    }
  }
  const nonZero = [...balances.entries()].filter(([, balance]) => balance !== 0);
  if (nonZero.length > 0) {
    throw new SplitError(409, "MEMBER_HAS_BALANCE", "Every balance must be ₹0.00 before the group can be deleted. Archive it instead.", {
      memberIds: nonZero.map(([id]) => id),
    });
  }
  const pending = await collection(SETTLEMENTS).findOne(pendingSettlementFilter(group._id, []), {
    session,
    projection: { _id: 1 },
  });
  if (pending) {
    throw new SplitError(409, "MEMBER_HAS_PENDING_SETTLEMENTS", "The group has pending settlements. Resolve them first.");
  }
};

/** Currency is immutable once the group has financial activity (R-4, §9 #17). */
const hasFinancialActivity = async (group, session) => {
  if (group.ledgerSeq > 0) return true;
  const settlement = await collection(SETTLEMENTS).findOne(
    { group: new mongoose.Types.ObjectId(String(group._id)) },
    { session, projection: { _id: 1 } }
  );
  if (settlement) return true;
  const expense = await collection("split_expenses").findOne(
    { group: new mongoose.Types.ObjectId(String(group._id)) },
    { session, projection: { _id: 1 } }
  );
  return Boolean(expense);
};

module.exports = {
  ledgerBalances,
  assertMemberCanExit,
  assertGroupCanBeDeleted,
  hasFinancialActivity,
  CacheDriftError,
};
