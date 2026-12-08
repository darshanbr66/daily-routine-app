const mongoose = require("mongoose");

const SplitInvite = require("../../models/split/SplitInvite");
const { SplitError, validationError } = require("../../utils/split/SplitError");
const { runFinanceTransaction } = require("./transaction");
const { gate } = require("./groupGate");
const activity = require("./activity.service");
const guards = require("./financialGuards");
const access = require("./access.service");
const { can, assertAllowed, isPlaceholder, isDirect } = require("./permissions");
const groups = require("./group.service");
const v = require("./validation");

/**
 * Members: add (registered user or placeholder, including re-adding a
 * former member with the SAME member id), change role, rename a
 * placeholder, remove and leave (security §3.2, FR-2.1–FR-2.8).
 *
 * Remove and leave are financial operations: they respect the financial
 * lock and, inside the transaction, require a zero ledger balance that
 * matches the cache and no pending settlement (CC-8, SL-9).
 */
const notEligible = (message) => new SplitError(422, "MEMBER_NOT_ELIGIBLE", message);

const findTarget = (group, memberId) => {
  const member = group.members.id(memberId);
  if (!member) throw new SplitError(404, "NOT_FOUND", "Member not found.");
  return member;
};

const revokeOpenInvites = (group, memberId, session) =>
  SplitInvite.updateMany(
    { group: group._id, member: memberId, acceptedAt: null, revokedAt: null },
    { $set: { revokedAt: new Date() } },
    { session }
  );

/* ------------------------------------------------------------------ */
/* Add                                                                 */
/* ------------------------------------------------------------------ */

const addMember = async (user, groupId, body) => {
  const entry = groups.readNewMember(body, "body");
  let users = new Map();
  if (entry.kind === "user") {
    users = await groups.loadActiveUsers([entry.userId]);
    if (!users.get(String(entry.userId))) throw groups.userNotAvailable("userId");
  }

  let memberId = null;
  await runFinanceTransaction({}, async (session) => {
    const group = await gate(groupId, session);
    const actor = groups.actorIn(group, user.id);
    assertAllowed(can.addMembers(group, actor), group, "Only the owner or an admin can add members to this group.");

    if (access.activeCount(group) >= groups.MAX_ACTIVE_MEMBERS) {
      throw new SplitError(422, "MEMBER_LIMIT_REACHED", `A group can have at most ${groups.MAX_ACTIVE_MEMBERS} members.`);
    }

    const now = new Date();
    let member;
    let action = "member_added";

    if (entry.kind === "user") {
      const existing = group.members.find((m) => m.user && String(m.user) === String(entry.userId));
      if (existing && existing.status === "active") {
        throw new SplitError(409, "ALREADY_MEMBER", "This person is already a member of the group.");
      }
      if (existing && existing.anonymized) throw notEligible("This member can't be added back.");
      if (existing) {
        // re-add a former member: same member id, history stays continuous (security §3.3)
        existing.status = "active";
        existing.role = "member";
        existing.leftAt = null;
        existing.leftAtSeq = null;
        existing.displayName = groups.userDisplayName(users.get(String(entry.userId)));
        member = existing;
      } else {
        if (group.members.length >= groups.MAX_MEMBER_RECORDS) {
          throw new SplitError(422, "MEMBER_LIMIT_REACHED", "This group has reached its member history limit.");
        }
        group.members.push({
          _id: new mongoose.Types.ObjectId(),
          user: entry.userId,
          displayName: groups.userDisplayName(users.get(String(entry.userId))),
          role: "member",
          status: "active",
          joinedAt: now,
        });
        member = group.members[group.members.length - 1];
      }
    } else {
      if (group.members.length >= groups.MAX_MEMBER_RECORDS) {
        throw new SplitError(422, "MEMBER_LIMIT_REACHED", "This group has reached its member history limit.");
      }
      group.members.push({
        _id: new mongoose.Types.ObjectId(),
        user: null,
        displayName: entry.displayName,
        email: entry.email,
        role: "member",
        status: "active",
        joinedAt: now,
      });
      member = group.members[group.members.length - 1];
    }

    await group.save({ session });
    await activity.record(session, {
      group: group._id,
      actorUser: user.id,
      actorMember: actor._id,
      action,
      target: { type: "member", id: member._id },
      involvedMembers: [member._id],
      sequenceAfter: group.ledgerSeq,
    });
    memberId = String(member._id);
    return {};
  });
  return { memberId, view: await groups.viewFor(groupId, user.id) };
};

/* ------------------------------------------------------------------ */
/* Role / placeholder details                                          */
/* ------------------------------------------------------------------ */

const updateMember = async (user, groupId, memberId, body) => {
  v.requireBody(body, "body", ["role", "displayName", "email"]);
  if (Object.keys(body).length === 0) throw validationError("body", "Nothing to change.");
  if (body.role !== undefined && body.role === "owner") {
    throw notEligible("Use “Transfer ownership” to make someone the owner.");
  }
  const role = body.role === undefined ? undefined : v.oneOf(body.role, "role", ["admin", "member"]);
  const displayName = v.text(body.displayName, "displayName", { max: 60, optional: true });
  const email = body.email === undefined ? undefined : v.email(body.email, "email");

  await runFinanceTransaction({}, async (session) => {
    const group = await gate(groupId, session);
    const actor = groups.actorIn(group, user.id);
    const target = findTarget(group, memberId);
    if (String(target._id) === String(actor._id)) {
      if (isDirect(group)) assertAllowed(false, group, "");
      throw new SplitError(403, "FORBIDDEN_ROLE", "You can't change your own role.");
    }
    assertAllowed(can.manageMember(group, actor, target), group, "Only the owner or an admin can change members, and never the owner.");
    if (target.status !== "active") throw notEligible("Former members can't be changed. Add them back first.");

    const entries = [];
    if (role !== undefined && role !== target.role) {
      if (role === "admin" && isPlaceholder(target)) throw notEligible("A placeholder can't be an admin until they join with an account.");
      if (target.anonymized) throw notEligible("This member can't be changed.");
      entries.push({ action: "member_role_changed", summary: { from: target.role, to: role } });
      target.role = role;
    }
    if (displayName !== undefined || email !== undefined) {
      if (!isPlaceholder(target)) throw notEligible("Only a placeholder's name and email can be edited; members with an account manage their own.");
      const changed = [];
      if (displayName !== undefined && displayName !== target.displayName) {
        target.displayName = displayName;
        changed.push("displayName");
      }
      if (email !== undefined && email !== target.email) {
        target.email = email;
        changed.push("email");
      }
      if (changed.length > 0) entries.push({ action: "member_renamed", summary: { changedFields: changed } });
    }
    if (entries.length === 0) return {};

    await group.save({ session });
    await activity.record(
      session,
      entries.map((entry) => ({
        group: group._id,
        actorUser: user.id,
        actorMember: actor._id,
        action: entry.action,
        target: { type: "member", id: target._id },
        summary: entry.summary,
        involvedMembers: [target._id],
        sequenceAfter: group.ledgerSeq,
      }))
    );
    return {};
  });
  return groups.viewFor(groupId, user.id);
};

/* ------------------------------------------------------------------ */
/* Remove / leave                                                      */
/* ------------------------------------------------------------------ */

const markExited = (group, member, status) => {
  member.status = status;
  member.leftAt = new Date();
  member.leftAtSeq = group.ledgerSeq;
};

const removeMember = async (user, groupId, memberId, idempotency) => {
  const outcome = await groups.withDriftLock(groupId, () =>
    runFinanceTransaction({ idempotency }, async (session) => {
      const group = await gate(groupId, session, { financial: true });
      const actor = groups.actorIn(group, user.id);
      const target = findTarget(group, memberId);
      if (String(target._id) === String(actor._id)) {
        if (isDirect(group)) assertAllowed(false, group, "");
        throw new SplitError(403, "FORBIDDEN_ROLE", "To leave the group yourself, use “Leave group”.");
      }
      assertAllowed(can.manageMember(group, actor, target), group, "Only the owner or an admin can remove members, and never the owner.");
      if (target.status !== "active") throw notEligible("This person is not an active member.");

      await guards.assertMemberCanExit(group, target, session);
      markExited(group, target, "removed");
      await group.save({ session });
      await revokeOpenInvites(group, target._id, session);
      await activity.record(session, {
        group: group._id,
        actorUser: user.id,
        actorMember: actor._id,
        action: "member_removed",
        target: { type: "member", id: target._id },
        involvedMembers: [target._id],
        sequenceAfter: group.ledgerSeq,
      });
      return { ref: { id: group._id } };
    })
  );
  return { replayed: Boolean(outcome && outcome.replayed), view: await groups.viewFor(groupId, user.id) };
};

const leaveGroup = async (user, groupId, idempotency) => {
  const outcome = await groups.withDriftLock(groupId, () =>
    runFinanceTransaction({ idempotency }, async (session) => {
      const group = await gate(groupId, session, { financial: true });
      const actor = groups.actorIn(group, user.id);
      if (actor.role === "owner" && !isDirect(group)) {
        throw new SplitError(
          409,
          "OWNER_MUST_TRANSFER",
          "Transfer ownership to another member before leaving, or archive the group."
        );
      }
      assertAllowed(can.leave(group, actor), group, "You can't leave this group.");

      await guards.assertMemberCanExit(group, actor, session);
      markExited(group, actor, "left");
      await group.save({ session });
      await activity.record(session, {
        group: group._id,
        actorUser: user.id,
        actorMember: actor._id,
        action: "member_left",
        target: { type: "member", id: actor._id },
        involvedMembers: [actor._id],
        sequenceAfter: group.ledgerSeq,
      });
      return { ref: { id: group._id } };
    })
  );
  return { replayed: Boolean(outcome && outcome.replayed), view: await groups.viewFor(groupId, user.id) };
};

module.exports = { addMember, updateMember, removeMember, leaveGroup };
