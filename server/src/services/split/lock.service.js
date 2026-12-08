const SplitGroup = require("../../models/split/SplitGroup");
const { runFinanceTransaction } = require("./transaction");
const activity = require("./activity.service");

/**
 * Group-level financial lock (financial rules §11.7, FL-1–FL-6).
 *
 * There is deliberately NO API endpoint to lock or unlock a group
 * (API §2: "no endpoints for locking/unlocking groups"). Locks are set:
 *   - automatically, by the system (cache drift found by a guard now;
 *     ledger invariant / reconciliation failures from Phase 4);
 *   - by the operator's recovery scripts (Phase 4).
 * Unlocking is only possible through the reviewed recovery procedure
 * after a clean reconciliation (FL-5), so Phase 2 ships no unlock.
 *
 * While locked, the group gate refuses financial writes with
 * 423 GROUP_LOCKED; reads and non-financial changes continue (FL-2).
 */
const lockGroup = async (groupId, { reason, incidentId = null, lockedBy = "system" } = {}) => {
  if (typeof reason !== "string" || reason.length === 0) throw new Error("lockGroup needs a reason.");
  let locked = false;
  await runFinanceTransaction({}, async (session) => {
    const group = await SplitGroup.findOneAndUpdate(
      { _id: groupId, status: { $ne: "deleted" }, "financialLock.state": "unlocked" },
      {
        $set: {
          "financialLock.state": "locked",
          "financialLock.reason": reason,
          "financialLock.incidentId": incidentId,
          "financialLock.lockedAt": new Date(),
          "financialLock.lockedBy": lockedBy,
        },
        $inc: { writeSeq: 1 },
      },
      { session, returnDocument: "after" }
    );
    if (!group) return {}; // already locked (or gone): nothing to do
    locked = true;
    await activity.record(session, {
      group: group._id,
      actorUser: null,
      actorMember: null,
      action: "group_locked",
      target: { type: "group", id: group._id },
      involvedMembers: [],
      sequenceAfter: group.ledgerSeq,
    });
    if (lockedBy === "system") console.error(`[split] GROUP_LOCKED group=${group._id} reason=${reason}`);
    return {};
  });
  return locked;
};

module.exports = { lockGroup };
