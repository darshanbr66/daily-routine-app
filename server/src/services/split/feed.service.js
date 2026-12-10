const mongoose = require("mongoose");

const SplitGroup = require("../../models/split/SplitGroup");
const SplitActivity = require("../../models/split/SplitActivity");
const SplitNotification = require("../../models/split/SplitNotification");
const SplitUserPreferences = require("../../models/split/SplitUserPreferences");
const { SplitError, validationError } = require("../../utils/split/SplitError");
const access = require("./access.service");
const balances = require("./balance.service");
const lockService = require("./lock.service");
const outbox = require("./outbox.service");
const v = require("./validation");

/**
 * Phase 6.2–6.3: activity feeds, in-app notifications and preferences.
 *
 * Activity records hold ids, field names and amounts, never names (ADR-017);
 * names are resolved at read time from the group. Amounts are shown only
 * while the group's figures are verified (FL-7, R7): otherwise they are
 * null and `financialsHidden` is true. Former members see only records
 * that involve them (C1, API §3.10). Notifications are rendered the same
 * way from their activity record, so they never carry stale names or
 * hidden amounts.
 */
const PAGE = 20;
const oid = (id) => new mongoose.Types.ObjectId(String(id));

const encodeCursor = (doc) => Buffer.from(`${new Date(doc.createdAt).toISOString()}|${doc._id}`).toString("base64url");
const decodeCursor = (cursor) => {
  const text = typeof cursor === "string" && cursor.length <= 80 ? Buffer.from(cursor, "base64url").toString("utf8") : "";
  const match = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\|([a-f0-9]{24})$/.exec(text);
  if (!match) throw validationError("cursor", "Invalid cursor.");
  return { $or: [{ createdAt: { $lt: new Date(match[1]) } }, { createdAt: new Date(match[1]), _id: { $lt: oid(match[2]) } }] };
};

/** Figures hidden for a group? Cached per request. */
const hiddenChecker = () => {
  const cache = new Map();
  return async (group) => {
    const key = String(group._id);
    if (!cache.has(key)) {
      cache.set(
        key,
        (async () => {
          if (lockService.isLocked(group)) return true;
          const result = await balances.verifiedBalances(group);
          return result.status !== balances.VERIFIED;
        })()
      );
    }
    return cache.get(key);
  };
};

const nameIn = (group, memberId) => {
  const m = (group.members || []).find((x) => String(x._id) === String(memberId));
  if (!m) return null;
  return m.anonymized ? "Former member" : m.displayName;
};

/* ------------------------------------------------------------------ */
/* Readable text                                                       */
/* ------------------------------------------------------------------ */

const PHRASES = Object.freeze({
  group_created: "created the group",
  group_updated: "changed group settings",
  group_archived: "archived the group",
  group_unarchived: "unarchived the group",
  group_locked: "Balances are being checked; changes are paused",
  group_unlocked: "Balance checks finished; changes are open again",
  lock_incident_attached: "Balance check updated",
  balances_corrected: "Balances were corrected after a check",
  member_added: "added {target}",
  member_removed: "removed {target}",
  member_left: "left the group",
  member_linked: "joined the group",
  member_role_changed: "changed {target}'s role",
  member_renamed: "renamed {target}",
  member_anonymized: "A member deleted their account",
  ownership_transferred: "made {target} the owner",
  invite_created: "created an invite link for {target}",
  invite_revoked: "revoked {target}'s invite link",
  invite_emailed: "emailed an invite to {target}",
  expense_created: "added “{description}”",
  expense_updated: "edited “{description}”",
  expense_deleted: "deleted “{description}”",
  expense_restored: "restored “{description}”",
  expense_flagged: "flagged “{description}”",
  expense_flag_resolved: "resolved the flag on “{description}”",
  receipt_added: "added a receipt",
  receipt_removed: "removed a receipt",
  settlement_recorded: "recorded a {kind}",
  settlement_confirmed: "confirmed a {kind}",
  settlement_rejected: "rejected a {kind}",
  settlement_cancelled: "cancelled a {kind}",
  settlement_reminded: "sent a reminder",
});
const SYSTEM = new Set(["group_locked", "group_unlocked", "lock_incident_attached", "balances_corrected", "member_anonymized"]);
const KIND_WORD = { payment: "payment", waiver: "request to forgive a debt", reversal: "request to undo a payment" };

/** One activity record → view with readable text (names resolved now). */
const activityView = (a, group, { hidden, viewerMember }) => {
  const actor = a.actorMember ? (viewerMember && String(a.actorMember) === String(viewerMember) ? "You" : nameIn(group, a.actorMember) || "Former member") : null;
  const target = a.target && a.target.type === "member" ? (viewerMember && String(a.target.id) === String(viewerMember) ? "you" : nameIn(group, a.target.id) || "a former member") : "";
  const summary = a.summary || {};
  const description = String(summary.description || "");
  const phrase = (PHRASES[a.action] || a.action)
    .replace("{target}", target)
    .replace("{description}", a.target && a.target.type === "settlement" ? "" : description)
    .replace("{kind}", KIND_WORD[description] || "payment");
  const amount = hidden || !Number.isSafeInteger(summary.amountMinor) ? null : summary.amountMinor;
  return {
    id: String(a._id),
    groupId: String(a.group),
    action: a.action,
    actorMemberId: a.actorMember ? String(a.actorMember) : null,
    text: SYSTEM.has(a.action) || !actor ? phrase : `${actor} ${phrase}`,
    target: a.target ? { type: a.target.type || null, id: a.target.id ? String(a.target.id) : null, version: a.target.version ?? null } : null,
    amountMinor: amount,
    fromAmountMinor: hidden || !Number.isSafeInteger(summary.fromAmountMinor) ? null : summary.fromAmountMinor,
    changedFields: Array.isArray(summary.changedFields) ? summary.changedFields : [],
    currency: group.currency,
    financialsHidden: Boolean(hidden),
    createdAt: new Date(a.createdAt).toISOString(),
  };
};

/* ------------------------------------------------------------------ */
/* Feeds                                                               */
/* ------------------------------------------------------------------ */

/** GET /groups/:groupId/activity?cursor= — members see everything, former members their own (C1). */
const groupActivity = async (req) => {
  const group = await SplitGroup.findById(req.split.groupId).lean();
  const resolved = group && access.resolveAccess(group, req.user.id);
  if (!resolved) throw new SplitError(404, "NOT_FOUND", "Group not found.");
  const filter = { group: group._id };
  if (resolved.level !== "active") filter.involvedMembers = resolved.member._id;
  if (req.query.cursor !== undefined) filter.$and = [decodeCursor(req.query.cursor)];
  const rows = await SplitActivity.find(filter).sort({ createdAt: -1, _id: -1 }).limit(PAGE + 1).lean();
  const hidden = await hiddenChecker()(group);
  const page = rows.slice(0, PAGE);
  return {
    items: page.map((a) => activityView(a, group, { hidden, viewerMember: resolved.member._id })),
    nextCursor: rows.length > PAGE ? encodeCursor(page[page.length - 1]) : null,
    financialsHidden: hidden,
  };
};

const myMemberships = async (userId) => {
  const groups = await SplitGroup.find({ status: { $ne: "deleted" }, members: { $elemMatch: { user: oid(userId), anonymized: false } } }).lean();
  return groups
    .map((group) => ({ group, resolved: access.resolveAccess(group, userId) }))
    .filter((x) => x.resolved);
};

/** GET /activity?cursor= — what I did or what involved me, across my groups. */
const myActivity = async (req) => {
  const memberships = await myMemberships(req.user.id);
  if (memberships.length === 0) return { items: [], nextCursor: null };
  const byGroup = new Map(memberships.map((x) => [String(x.group._id), x]));
  const filter = {
    $or: memberships.flatMap(({ group, resolved }) => [
      { group: group._id, involvedMembers: resolved.member._id },
      { group: group._id, actorMember: resolved.member._id },
    ]),
  };
  if (req.query.cursor !== undefined) filter.$and = [decodeCursor(req.query.cursor)];
  const rows = await SplitActivity.find(filter).sort({ createdAt: -1, _id: -1 }).limit(PAGE + 1).lean();
  const isHidden = hiddenChecker();
  const page = rows.slice(0, PAGE);
  const items = [];
  for (const a of page) {
    const { group, resolved } = byGroup.get(String(a.group));
    items.push({ ...activityView(a, group, { hidden: await isHidden(group), viewerMember: resolved.member._id }), groupName: group.name });
  }
  return { items, nextCursor: rows.length > PAGE ? encodeCursor(page[page.length - 1]) : null };
};

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

const REMINDER_TEXT = "Reminder: a payment is waiting for you to confirm";

/** GET /notifications?cursor= → { items, nextCursor, unreadCount } */
const listNotifications = async (req) => {
  const user = oid(req.user.id);
  const filter = { user };
  if (req.query.cursor !== undefined) filter.$and = [decodeCursor(req.query.cursor)];
  const [rows, unreadCount] = await Promise.all([
    SplitNotification.find(filter).sort({ createdAt: -1, _id: -1 }).limit(PAGE + 1).lean(),
    SplitNotification.countDocuments({ user, readAt: null }),
  ]);
  const page = rows.slice(0, PAGE);
  const groupIds = [...new Set(page.map((n) => String(n.group)).filter(Boolean))];
  const groups = new Map((await SplitGroup.find({ _id: { $in: groupIds.map(oid) } }).lean()).map((g) => [String(g._id), g]));
  const activities = new Map((await SplitActivity.find({ _id: { $in: page.map((n) => n.activity).filter(Boolean) } }).lean()).map((a) => [String(a._id), a]));
  const isHidden = hiddenChecker();
  const items = [];
  for (const n of page) {
    const group = groups.get(String(n.group));
    const resolved = group && group.status !== "deleted" ? access.resolveAccess(group, req.user.id) : null;
    const a = n.activity ? activities.get(String(n.activity)) : null;
    let view = null;
    // only what the reader may still see: former members only records that involve them
    if (resolved && a && (resolved.level === "active" || (a.involvedMembers || []).some((m) => String(m) === String(resolved.member._id)))) {
      view = activityView(a, group, { hidden: await isHidden(group), viewerMember: resolved.member._id });
    }
    items.push({
      id: String(n._id),
      type: n.type,
      groupId: resolved ? String(n.group) : null,
      groupName: resolved ? group.name : null,
      settlementId: resolved && n.settlement ? String(n.settlement) : null,
      text: n.type === "settlement_reminder" ? REMINDER_TEXT : view ? view.text : "Something changed in a group you were in",
      amountMinor: view ? view.amountMinor : null,
      currency: group ? group.currency : null,
      read: Boolean(n.readAt),
      createdAt: new Date(n.createdAt).toISOString(),
    });
  }
  return { items, nextCursor: rows.length > PAGE ? encodeCursor(page[page.length - 1]) : null, unreadCount };
};

/** POST /notifications/read { ids: [..] } or { all: true } — only the caller's own. */
const markRead = async (req) => {
  const body = req.body || {};
  v.requireBody(body, "body", ["ids", "all"]);
  const user = oid(req.user.id);
  let filter;
  if (body.all === true) filter = { user, readAt: null };
  else {
    if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > 100) throw validationError("ids", "Send 1–100 notification ids, or all: true.");
    filter = { user, readAt: null, _id: { $in: body.ids.map((id) => v.objectId(id, "Notification")) } };
  }
  const result = await SplitNotification.updateMany(filter, { $set: { readAt: new Date() } });
  return { updated: result.modifiedCount, unreadCount: await SplitNotification.countDocuments({ user, readAt: null }) };
};

/* ------------------------------------------------------------------ */
/* Preferences (API §3.11)                                             */
/* ------------------------------------------------------------------ */

const getPreferences = (req) => outbox.preferencesOf(req.user.id);

const updatePreferences = async (req) => {
  const body = req.body || {};
  v.requireBody(body, "body", ["dashboardCard", "email", "defaultCurrency"]);
  const set = {};
  const bool = (value, field) => {
    if (typeof value !== "boolean") throw validationError(field, "Must be true or false.");
    return value;
  };
  if (body.dashboardCard !== undefined) {
    v.requireBody(body.dashboardCard, "dashboardCard", ["visible", "maskAmounts"]);
    if (body.dashboardCard.visible !== undefined) set["dashboardCard.visible"] = bool(body.dashboardCard.visible, "dashboardCard.visible");
    if (body.dashboardCard.maskAmounts !== undefined) set["dashboardCard.maskAmounts"] = bool(body.dashboardCard.maskAmounts, "dashboardCard.maskAmounts");
  }
  if (body.email !== undefined) {
    v.requireBody(body.email, "email", ["settlementConfirmations", "reminders"]);
    if (body.email.settlementConfirmations !== undefined) set["email.settlementConfirmations"] = bool(body.email.settlementConfirmations, "email.settlementConfirmations");
    if (body.email.reminders !== undefined) set["email.reminders"] = bool(body.email.reminders, "email.reminders");
  }
  if (body.defaultCurrency !== undefined) {
    if (body.defaultCurrency !== "INR") throw validationError("defaultCurrency", "Only INR is available in v1.");
    set.defaultCurrency = body.defaultCurrency;
  }
  if (Object.keys(set).length > 0) {
    await SplitUserPreferences.updateOne({ user: oid(req.user.id) }, { $set: set, $setOnInsert: { user: oid(req.user.id) } }, { upsert: true, runValidators: true });
  }
  return outbox.preferencesOf(req.user.id);
};

module.exports = { groupActivity, myActivity, listNotifications, markRead, getPreferences, updatePreferences, activityView, myMemberships, hiddenChecker };
