const mongoose = require("mongoose");

const SplitGroup = require("../../models/split/SplitGroup");
const SplitSettlement = require("../../models/split/SplitSettlement");
const SplitInvite = require("../../models/split/SplitInvite");
const SplitNotification = require("../../models/split/SplitNotification");
const SplitUserPreferences = require("../../models/split/SplitUserPreferences");
const { SplitError } = require("../../utils/split/SplitError");
const { runFinanceTransaction } = require("./transaction");
const { gate } = require("./groupGate");
const activity = require("./activity.service");
const balances = require("./balance.service");
const lockService = require("./lock.service");

/**
 * Identity lifecycle (Phase 6.4; financial rules §11.9–11.10; API §3.11a;
 * ADR-020, F3).
 *
 * `deletionCheck(userId)` lists everything that blocks deleting the
 * account, each with a plain explanation and the actions that resolve it.
 * `anonymizeSplitIdentity(userId)` re-checks and REFUSES while any blocker
 * exists — there is no override (F3). When allowed it removes the user's
 * identity from every mutable Split & Settle record (memberships, invites,
 * settlement user references, receipt metadata, quota, preferences,
 * notifications, personal expenses) and writes `member_anonymized` per group. It never
 * touches the ledger, revisions, transitions, activity history, recovery
 * actions or idempotency records: those keep only ids, which no longer
 * resolve to a person once the account is gone.
 *
 * Exceptional deletion (overriding blockers) is NOT implemented: it waits
 * for legal review (roadmap external dependencies).
 */
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const ANON_NAME = "Former member";

const EXPLAIN = Object.freeze({
  balance: "You still owe or are owed money in this group. Settle up or forgive the balance first.",
  balance_unverified: "Balances in this group are being checked. Try again when the check finishes.",
  pending_confirm: "Someone is waiting for you to confirm or reject a payment.",
  pending_own: "A payment you recorded or requested is still waiting for confirmation. Cancel it or remind the other person.",
  group_owner: "You own this group. Make another member the owner, or archive the group.",
  group_locked: "This group's balances are being checked, so nothing can change yet. You'll be able to continue when the check finishes.",
});

const deletionCheck = async (userId) => {
  const user = oid(userId);
  const groups = await SplitGroup.find({ status: { $ne: "deleted" }, members: { $elemMatch: { user, status: "active", anonymized: false } } }).lean();
  const blockers = [];
  for (const group of groups) {
    const me = group.members.find((m) => m.user && String(m.user) === String(user) && m.status === "active");
    const base = { groupId: String(group._id), groupName: group.name };
    if (lockService.isLocked(group)) {
      blockers.push({ type: "group_locked", ...base, explanation: EXPLAIN.group_locked, actions: [] });
    } else {
      const result = await balances.verifiedBalances(group);
      if (result.status !== balances.VERIFIED) blockers.push({ type: "balance_unverified", ...base, explanation: EXPLAIN.balance_unverified, actions: [] });
      else if (me.balanceMinor !== 0) {
        blockers.push({
          type: "balance",
          ...base,
          balanceMinor: me.balanceMinor,
          currency: group.currency,
          explanation: EXPLAIN.balance,
          actions: me.balanceMinor < 0 ? ["record_payment", "request_waiver"] : ["record_payment", "forgive"],
        });
      }
    }
    const others = group.members.filter((m) => m.status === "active" && String(m._id) !== String(me._id));
    if (me.role === "owner" && others.length > 0) {
      blockers.push({ type: "group_owner", ...base, explanation: EXPLAIN.group_owner, actions: group.status === "archived" ? ["transfer_ownership"] : ["transfer_ownership", "archive_group"] });
    }
    const pending = await SplitSettlement.find({
      group: group._id,
      status: "pending",
      $or: [{ confirmerMember: me._id }, { recordedByMember: me._id }, { payer: me._id }, { receiver: me._id }, { requestedBy: me._id }],
    }).lean();
    for (const s of pending) {
      const confirmer = String(s.confirmerMember) === String(me._id);
      blockers.push({
        type: "pending_settlement",
        ...base,
        settlementId: String(s._id),
        role: confirmer ? "confirmer" : String(s.recordedByMember) === String(me._id) || String(s.requestedBy) === String(me._id) ? "recorder" : "party",
        explanation: confirmer ? EXPLAIN.pending_confirm : EXPLAIN.pending_own,
        actions: confirmer ? ["confirm", "reject"] : ["cancel", "remind"],
      });
    }
  }
  return { canDelete: blockers.length === 0, blockers };
};

/**
 * Anonymize the user's Split & Settle identity. For the future account
 * deletion flow (no HTTP route): refuses with 409 ACCOUNT_HAS_BLOCKERS and
 * the current blockers. Each group is changed in its own transaction
 * through the group gate, re-checking the member's balance inside it.
 */
const anonymizeSplitIdentity = async (userId) => {
  const check = await deletionCheck(userId);
  if (!check.canDelete) throw new SplitError(409, "ACCOUNT_HAS_BLOCKERS", "Resolve these first.", { blockers: check.blockers });
  const user = oid(userId);
  const groups = await SplitGroup.find({ "members.user": user }, { _id: 1 }).lean();
  for (const { _id } of groups) {
    await runFinanceTransaction({}, async (session) => {
      const group = await gate(_id, session);
      const mine = group.members.filter((m) => m.user && String(m.user) === String(user));
      if (mine.some((m) => m.status === "active" && m.balanceMinor !== 0)) throw new SplitError(409, "ACCOUNT_HAS_BLOCKERS", "A balance changed. Check again.");
      const now = new Date();
      await SplitGroup.collection.updateOne(
        { _id: group._id },
        {
          $set: {
            "members.$[a].status": "left",
            "members.$[a].leftAt": now,
            "members.$[a].leftAtSeq": group.ledgerSeq,
            "members.$[m].user": null,
            "members.$[m].email": null,
            "members.$[m].displayName": ANON_NAME,
            "members.$[m].anonymized": true,
          },
        },
        { session, arrayFilters: [{ "a.user": user, "a.status": "active" }, { "m.user": user }] }
      );
      await activity.record(
        session,
        mine.map((m) => ({ group: group._id, actorUser: null, actorMember: null, action: "member_anonymized", target: { type: "member", id: m._id }, involvedMembers: [m._id], sequenceAfter: group.ledgerSeq }))
      );
      return {};
    });
  }
  const db = mongoose.connection;
  // *User references are the settlement fields the model marks mutable for exactly this purpose
  await Promise.all([
    SplitSettlement.collection.updateMany({ payerUser: user }, { $set: { payerUser: null } }),
    SplitSettlement.collection.updateMany({ receiverUser: user }, { $set: { receiverUser: null } }),
    SplitSettlement.collection.updateMany({ confirmerUser: user }, { $set: { confirmerUser: null } }),
    SplitInvite.deleteMany({ $or: [{ createdBy: user }, { acceptedBy: user }] }),
    SplitNotification.deleteMany({ user }),
    // personal expenses are the user's own private records (Phase 7): nobody else's history depends on them
    db.collection("split_expenses").deleteMany({ scope: "personal", owner: user }),
    SplitUserPreferences.deleteMany({ user }),
    db.collection("splitReceipts.files").updateMany({ "metadata.uploadedBy": user }, { $set: { "metadata.uploadedBy": null } }),
    db.collection("split_receipt_quotas").deleteOne({ _id: user }),
  ]);
  return { anonymizedGroups: groups.length };
};

module.exports = { deletionCheck, anonymizeSplitIdentity, ANON_NAME };
