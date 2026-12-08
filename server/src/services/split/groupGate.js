const SplitGroup = require("../../models/split/SplitGroup");
const { SplitError } = require("../../utils/split/SplitError");

/**
 * Group gate (financial rules CC-3, backend architecture §4, ADR-014).
 *
 * The FIRST write of every Split & Settle transaction is a conditional
 * update of the group document that increments `writeSeq`. Concurrent
 * transactions on the same group therefore write the same document,
 * conflict inside MongoDB and are serialized by abort-and-retry, on any
 * number of server instances. Every later read in the transaction sees a
 * state no concurrent writer can change before commit.
 *
 * Options:
 *   financial      — also require "financialLock.state": "unlocked"
 *                    (leave, remove, delete, currency change: they depend
 *                    on balances or amounts); non-financial changes (name,
 *                    icon, settings, adding members, roles, invites,
 *                    ownership transfer) continue while locked (FL-2).
 *   allowArchived  — the operation may run on an archived group
 *                    (unarchive, delete); otherwise archived → 423.
 *   ledgerEntries  — number of ledger entries the operation appends
 *                    (always 0 in Phase 2).
 *
 * Phase 2 note: writeSeq is incremented by every group write, not only
 * financial ones, so membership changes are serialized with each other
 * and with future financial writes.
 */
const LOCKED_MESSAGE = "Balances are being verified. Changes are paused.";

const notFound = () => new SplitError(404, "NOT_FOUND", "Group not found.");

/**
 * 423 GROUP_LOCKED (S5, S6): the message, the public reference and the
 * lock date only — never an amount, the internal incident id or the reason.
 */
const lockedError = (financialLock = null) =>
  new SplitError(423, "GROUP_LOCKED", LOCKED_MESSAGE, {
    reason: LOCKED_MESSAGE,
    reference: (financialLock && financialLock.publicRef) || null,
    since: financialLock && financialLock.lockedAt ? new Date(financialLock.lockedAt).toISOString().slice(0, 10) : null,
  });

const gate = async (groupId, session, { financial = false, allowArchived = false, ledgerEntries = 0 } = {}) => {
  const filter = { _id: groupId, status: allowArchived ? { $in: ["active", "archived"] } : "active" };
  if (financial) filter["financialLock.state"] = "unlocked";

  const group = await SplitGroup.findOneAndUpdate(
    filter,
    { $inc: { writeSeq: 1, ledgerSeq: ledgerEntries } },
    { session, returnDocument: "after" }
  );
  if (group) return group;

  // Explain the refusal (read inside the same transaction).
  const current = await SplitGroup.findById(groupId, { status: 1, financialLock: 1 }, { session }).lean();
  if (!current || current.status === "deleted") throw notFound();
  if (current.status === "archived" && !allowArchived) {
    throw new SplitError(423, "GROUP_ARCHIVED", "This group is archived. Unarchive it to make changes.");
  }
  if (financial && current.financialLock && current.financialLock.state === "locked") {
    throw lockedError(current.financialLock);
  }
  throw notFound();
};

module.exports = { gate, lockedError, LOCKED_MESSAGE };
