const mongoose = require("mongoose");

const SplitGroup = require("../../models/split/SplitGroup");
const SplitInvite = require("../../models/split/SplitInvite");
const User = require("../../models/User");
const { INACTIVE_STATUSES } = require("../../utils/accountStatus");
const { SplitError, validationError, financialError } = require("../../utils/split/SplitError");
const { requireEnabledCurrency, LIMITS } = require("./engine");
const { runFinanceTransaction } = require("./transaction");
const { gate, lockedError } = require("./groupGate");
const activity = require("./activity.service");
const guards = require("./financialGuards");
const lockService = require("./lock.service");
const access = require("./access.service");
const balances = require("./balance.service");
const { can, assertAllowed, isRegistered } = require("./permissions");
const v = require("./validation");

/**
 * Groups: create, list, view, update, archive, delete, ownership
 * transfer and direct (two-person) groups. Members, invites and locks
 * live in member.service.js, invite.service.js and lock.service.js.
 *
 * Every write runs in runFinanceTransaction, starts with the group gate
 * (except creating a new group) and re-checks the caller's role on the
 * group read inside the transaction, never on data read before it.
 */
const MAX_ACTIVE_MEMBERS = LIMITS.MAX_PARTICIPANTS; // 50 (FR-2.1)
const MAX_MEMBER_RECORDS = 100; // active + former, bounds the embedded array

const userDisplayName = (user) => {
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return (name || "Member").slice(0, 60);
};

/** Active registered users by id; others (missing, blocked, inactive) are absent. */
const loadActiveUsers = async (ids) => {
  if (ids.length === 0) return new Map();
  const users = await User.find({ _id: { $in: ids }, status: { $nin: INACTIVE_STATUSES } })
    .select("firstName lastName")
    .lean();
  return new Map(users.map((user) => [String(user._id), user]));
};

const userNotAvailable = (field) =>
  new SplitError(422, "USER_NOT_AVAILABLE", "This person can't be added: their account was not found or is not active.", { field });

/**
 * The caller's member record on the group read inside the transaction.
 * Former members get 403 READ_ONLY_FORMER_MEMBER; anyone else 404.
 */
const actorIn = (group, userId) => {
  const resolved = access.resolveAccess(group, userId);
  if (!resolved) throw new SplitError(404, "NOT_FOUND", "Group not found.");
  if (resolved.level !== "active") {
    throw new SplitError(403, "READ_ONLY_FORMER_MEMBER", "You are no longer a member of this group, so you can only view it.");
  }
  return resolved.member;
};

/**
 * Locks the group when a guard found cache drift, then answers with the
 * standard 423 body: message, public reference and date — never an
 * amount or an internal id (CC-8, S5).
 */
const withDriftLock = async (groupId, run) => {
  try {
    return await run();
  } catch (error) {
    if (error && error.cacheDrift) throw lockedError(await lockService.lockForFailure(groupId, "cache_drift"));
    throw error;
  }
};

const viewFor = async (groupId, userId) => {
  const group = await SplitGroup.findById(groupId).lean();
  const resolved = access.resolveAccess(group, userId);
  if (!resolved) throw new SplitError(404, "NOT_FOUND", "Group not found.");
  return balances.verifiedGroupView(group, resolved);
};

/* ------------------------------------------------------------------ */
/* Create                                                              */
/* ------------------------------------------------------------------ */

const readSettings = (settings, field) => {
  if (settings === undefined) return {};
  v.requireBody(settings, field, ["simplifyDebts", "membersCanAddMembers"]);
  const out = {};
  if (settings.simplifyDebts !== undefined) out.simplifyDebts = v.bool(settings.simplifyDebts, `${field}.simplifyDebts`);
  if (settings.membersCanAddMembers !== undefined) {
    out.membersCanAddMembers = v.bool(settings.membersCanAddMembers, `${field}.membersCanAddMembers`);
  }
  return out;
};

/** A new member from request input: { userId } or { displayName, email? }. */
const readNewMember = (entry, field) => {
  v.requireBody(entry, field, ["userId", "displayName", "email"]);
  if (entry.userId !== undefined) {
    if (entry.displayName !== undefined || entry.email !== undefined) {
      throw validationError(field, "Give either userId (a registered user) or displayName (a placeholder), not both.");
    }
    return { kind: "user", userId: v.bodyObjectId(entry.userId, `${field}.userId`) };
  }
  return {
    kind: "placeholder",
    displayName: v.text(entry.displayName, `${field}.displayName`, { max: 60 }),
    email: v.email(entry.email, `${field}.email`),
  };
};

const createGroup = async (user, body, idempotency) => {
  v.requireBody(body, "body", ["name", "type", "icon", "color", "currency", "settings", "members"], ["name"]);
  const name = v.text(body.name, "name", { max: 60 });
  const type = body.type === undefined ? "other" : v.oneOf(body.type, "type", v.CREATABLE_TYPES);
  const icon = v.icon(body.icon, "icon") || "";
  const color = body.color === undefined ? "indigo" : v.oneOf(body.color, "color", v.GROUP_COLORS);
  const currency = requireEnabledCurrency(body.currency === undefined ? "INR" : body.currency).code;
  const settings = readSettings(body.settings, "settings");

  const requested = body.members === undefined ? [] : body.members;
  if (!Array.isArray(requested)) throw validationError("members", "members must be a list.");
  if (requested.length > MAX_ACTIVE_MEMBERS - 1) {
    throw new SplitError(422, "MEMBER_LIMIT_REACHED", `A group can have at most ${MAX_ACTIVE_MEMBERS} members.`);
  }
  const newMembers = requested.map((entry, index) => readNewMember(entry, `members[${index}]`));

  const seen = new Set([String(user.id)]);
  for (const [index, entry] of newMembers.entries()) {
    if (entry.kind !== "user") continue;
    if (seen.has(String(entry.userId))) {
      throw financialError("DUPLICATE_MEMBER", "The same person appears more than once.", { field: `members[${index}]` });
    }
    seen.add(String(entry.userId));
  }

  const users = await loadActiveUsers([user.id, ...newMembers.filter((e) => e.kind === "user").map((e) => e.userId)]);
  const creator = users.get(String(user.id));
  if (!creator) throw new SplitError(401, "UNAUTHENTICATED", "Authentication required.");
  newMembers.forEach((entry, index) => {
    if (entry.kind === "user" && !users.get(String(entry.userId))) throw userNotAvailable(`members[${index}].userId`);
  });

  const now = new Date();
  const ownerId = new mongoose.Types.ObjectId();
  const groupId = new mongoose.Types.ObjectId();
  const members = [
    { _id: ownerId, user: user.id, displayName: userDisplayName(creator), role: "owner", status: "active", joinedAt: now },
    ...newMembers.map((entry) =>
      entry.kind === "user"
        ? { _id: new mongoose.Types.ObjectId(), user: entry.userId, displayName: userDisplayName(users.get(String(entry.userId))), role: "member", status: "active", joinedAt: now }
        : { _id: new mongoose.Types.ObjectId(), user: null, displayName: entry.displayName, email: entry.email, role: "member", status: "active", joinedAt: now }
    ),
  ];

  const key = idempotency ? { ...idempotency, resourceId: groupId } : null;
  const outcome = await runFinanceTransaction({ idempotency: key }, async (session) => {
    await SplitGroup.create(
      [{ _id: groupId, name, type, icon, color, currency, createdBy: user.id, settings, members }],
      { session }
    );
    await activity.record(session, [
      { group: groupId, actorUser: user.id, actorMember: ownerId, action: "group_created", target: { type: "group", id: groupId }, involvedMembers: [ownerId], sequenceAfter: 0 },
      ...members.slice(1).map((member) => ({
        group: groupId,
        actorUser: user.id,
        actorMember: ownerId,
        action: "member_added",
        target: { type: "member", id: member._id },
        involvedMembers: [member._id],
        sequenceAfter: 0,
      })),
    ]);
    return { ref: { id: groupId, s: 201 } };
  });

  const id = outcome.replayed ? outcome.record.r.id : groupId;
  return { replayed: Boolean(outcome.replayed), view: await viewFor(id, user.id) };
};

/* ------------------------------------------------------------------ */
/* Read                                                                */
/* ------------------------------------------------------------------ */

const listGroups = async (user, { includeFormer = false } = {}) => {
  const groups = await SplitGroup.find({
    "members.user": user.id,
    status: { $in: ["active", "archived"] },
    type: { $ne: "direct" },
  })
    .sort({ updatedAt: -1 })
    .limit(MAX_MEMBER_RECORDS * 2)
    .lean();
  const entries = [];
  for (const group of groups) {
    const resolved = access.resolveAccess(group, user.id);
    if (!resolved) continue;
    if (resolved.level === "former" && !includeFormer) continue;
    entries.push({ group, resolved });
  }
  return balances.verifiedSummaries(entries);
};

/* ------------------------------------------------------------------ */
/* Update, archive, delete                                             */
/* ------------------------------------------------------------------ */

const updateGroup = async (user, groupId, body) => {
  v.requireBody(body, "body", ["name", "type", "icon", "color", "currency", "settings"]);
  if (Object.keys(body).length === 0) throw validationError("body", "Nothing to change.");
  const changes = {};
  if (body.name !== undefined) changes.name = v.text(body.name, "name", { max: 60 });
  if (body.type !== undefined) changes.type = v.oneOf(body.type, "type", v.CREATABLE_TYPES);
  if (body.icon !== undefined) changes.icon = v.icon(body.icon, "icon");
  if (body.color !== undefined) changes.color = v.oneOf(body.color, "color", v.GROUP_COLORS);
  if (body.currency !== undefined) changes.currency = requireEnabledCurrency(body.currency).code;
  const settings = readSettings(body.settings, "settings");

  await runFinanceTransaction({}, async (session) => {
    // a currency change is financial: it respects the lock (FL-2)
    const group = await gate(groupId, session, { financial: changes.currency !== undefined });
    const actor = actorIn(group, user.id);
    assertAllowed(can.editGroup(group, actor), group, "Only the owner or an admin can change the group.");

    if (changes.currency !== undefined && changes.currency !== group.currency) {
      if (await guards.hasFinancialActivity(group, session)) {
        throw new SplitError(409, "CURRENCY_LOCKED", "The currency can't change once the group has expenses or settlements.");
      }
    }

    const changed = [];
    for (const [field, value] of Object.entries(changes)) {
      if (group[field] !== value) {
        group[field] = value;
        changed.push(field);
      }
    }
    for (const [field, value] of Object.entries(settings)) {
      if (group.settings[field] !== value) {
        group.settings[field] = value;
        changed.push(`settings.${field}`);
      }
    }
    if (changed.length === 0) return {};
    await group.save({ session });
    await activity.record(session, {
      group: group._id,
      actorUser: user.id,
      actorMember: actor._id,
      action: "group_updated",
      target: { type: "group", id: group._id },
      summary: { changedFields: changed },
      involvedMembers: [actor._id],
      sequenceAfter: group.ledgerSeq,
    });
    return {};
  });
  return viewFor(groupId, user.id);
};

const setArchived = async (user, groupId, archived) => {
  await runFinanceTransaction({}, async (session) => {
    const group = await gate(groupId, session, { allowArchived: true });
    const actor = actorIn(group, user.id);
    assertAllowed(can.archive(group, actor), group, "Only the owner or an admin can archive the group.");
    const target = archived ? "archived" : "active";
    if (group.status === target) return {}; // already there: nothing to record
    group.status = target;
    await group.save({ session });
    await activity.record(session, {
      group: group._id,
      actorUser: user.id,
      actorMember: actor._id,
      action: archived ? "group_archived" : "group_unarchived",
      target: { type: "group", id: group._id },
      involvedMembers: [actor._id],
      sequenceAfter: group.ledgerSeq,
    });
    return {};
  });
  return viewFor(groupId, user.id);
};

const deleteGroup = async (user, groupId) =>
  withDriftLock(groupId, () =>
    runFinanceTransaction({}, async (session) => {
      const group = await gate(groupId, session, { financial: true, allowArchived: true });
      const actor = actorIn(group, user.id);
      assertAllowed(can.deleteGroup(group, actor), group, "Only the owner can delete the group.");
      await guards.assertGroupCanBeDeleted(group, session);
      group.status = "deleted";
      await group.save({ session });
      await SplitInvite.updateMany(
        { group: group._id, acceptedAt: null, revokedAt: null },
        { $set: { revokedAt: new Date() } },
        { session }
      );
      await activity.record(session, {
        group: group._id,
        actorUser: user.id,
        actorMember: actor._id,
        action: "group_deleted",
        target: { type: "group", id: group._id },
        involvedMembers: [actor._id],
        sequenceAfter: group.ledgerSeq,
      });
      return { ref: { id: group._id } };
    })
  ).then(() => ({ id: String(groupId), status: "deleted" }));

/* ------------------------------------------------------------------ */
/* Ownership transfer (FR-2.10, API §3.11b)                            */
/* ------------------------------------------------------------------ */

const transferOwnership = async (user, groupId, body, idempotency) => {
  v.requireBody(body, "body", ["toMemberId"], ["toMemberId"]);
  const toMemberId = v.bodyObjectId(body.toMemberId, "toMemberId");

  const outcome = await runFinanceTransaction({ idempotency }, async (session) => {
    // not a financial operation (API §3.11b): allowed while the group is locked (FL-2)
    const group = await gate(groupId, session);
    const actor = actorIn(group, user.id);
    assertAllowed(can.transferOwnership(group, actor), group, "Only the owner can transfer ownership.");
    const target = group.members.id(toMemberId);
    if (!target || target.status !== "active" || !isRegistered(target) || String(target._id) === String(actor._id)) {
      throw new SplitError(
        422,
        "MEMBER_NOT_ELIGIBLE",
        "Ownership can only go to another active member who has an account (not a placeholder)."
      );
    }
    actor.role = "admin";
    target.role = "owner";
    await group.save({ session });
    await activity.record(session, {
      group: group._id,
      actorUser: user.id,
      actorMember: actor._id,
      action: "ownership_transferred",
      target: { type: "member", id: target._id },
      summary: { from: String(actor._id), to: String(target._id) },
      involvedMembers: [actor._id, target._id],
      sequenceAfter: group.ledgerSeq,
    });
    return { ref: { id: group._id } };
  });
  return { replayed: Boolean(outcome && outcome.replayed), view: await viewFor(groupId, user.id) };
};

/* ------------------------------------------------------------------ */
/* Direct (two-person) groups (ADR-006)                                */
/* ------------------------------------------------------------------ */

const directKeyOf = (a, b) => [String(a), String(b)].sort().join(":");

const getOrCreateDirect = async (user, body) => {
  v.requireBody(body, "body", ["userId"], ["userId"]);
  const otherId = v.bodyObjectId(body.userId, "userId");
  if (String(otherId) === String(user.id)) {
    throw validationError("userId", "You can't create a two-person balance with yourself.");
  }
  const users = await loadActiveUsers([user.id, otherId]);
  if (!users.get(String(otherId))) throw userNotAvailable("userId");
  const me = users.get(String(user.id));
  if (!me) throw new SplitError(401, "UNAUTHENTICATED", "Authentication required.");

  const directKey = directKeyOf(user.id, otherId);
  const existing = await SplitGroup.findOne({ directKey, status: { $ne: "deleted" } }).lean();
  if (existing) return { created: false, view: await viewFor(existing._id, user.id) };

  const now = new Date();
  const groupId = new mongoose.Types.ObjectId();
  const mine = new mongoose.Types.ObjectId();
  const theirs = new mongoose.Types.ObjectId();
  try {
    await runFinanceTransaction({}, async (session) => {
      await SplitGroup.create(
        [
          {
            _id: groupId,
            name: "Direct",
            type: "direct",
            currency: "INR",
            createdBy: user.id,
            directKey,
            members: [
              { _id: mine, user: user.id, displayName: userDisplayName(me), role: "member", status: "active", joinedAt: now },
              { _id: theirs, user: otherId, displayName: userDisplayName(users.get(String(otherId))), role: "member", status: "active", joinedAt: now },
            ],
          },
        ],
        { session }
      );
      await activity.record(session, {
        group: groupId,
        actorUser: user.id,
        actorMember: mine,
        action: "group_created",
        target: { type: "group", id: groupId },
        involvedMembers: [mine, theirs],
        sequenceAfter: 0,
      });
      return {};
    });
  } catch (error) {
    // two requests created the same pair at once: the unique directKey kept one
    if (error && error.code === 11000 && String(error.message).includes("directKey")) {
      const winner = await SplitGroup.findOne({ directKey, status: { $ne: "deleted" } }).lean();
      if (winner) return { created: false, view: await viewFor(winner._id, user.id) };
    }
    throw error;
  }
  return { created: true, view: await viewFor(groupId, user.id) };
};

module.exports = {
  MAX_ACTIVE_MEMBERS,
  MAX_MEMBER_RECORDS,
  userDisplayName,
  loadActiveUsers,
  userNotAvailable,
  actorIn,
  withDriftLock,
  viewFor,
  readNewMember,
  createGroup,
  listGroups,
  updateGroup,
  setArchived,
  deleteGroup,
  transferOwnership,
  getOrCreateDirect,
  directKeyOf,
};
