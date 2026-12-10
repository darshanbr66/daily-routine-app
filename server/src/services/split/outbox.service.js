const mongoose = require("mongoose");

const SplitOutbox = require("../../models/split/SplitOutbox");
const SplitNotification = require("../../models/split/SplitNotification");
const SplitUserPreferences = require("../../models/split/SplitUserPreferences");

/**
 * Transactional outbox (ADR-016; database design §3.9; Phase 6.1).
 *
 * Enqueue: always inside the caller's transaction, so a side effect exists
 * exactly when its change committed. `activity.record` enqueues one
 * `notify` record for every action in NOTIFY_ACTIONS; settlements enqueue
 * their 3/7/30-day reminders; invite emails enqueue one `email` record.
 *
 * Handlers (run by outbox.worker.js, which is OFF by default):
 *   - idempotent: notifications are unique by (source, user); email jobs
 *     created by a handler are unique by `dedupeKey`;
 *   - never change financial state: a reminder re-reads the settlement and
 *     only notifies while it is still pending (C2, C8, SL-7);
 *   - email only if the recipient's opt-in is on AT SEND TIME (C14), except
 *     an invite email, which a member explicitly asked to send.
 * Emails carry no amounts; they say what happened and link to the app.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const REMINDER_DAYS = Object.freeze([3, 7, 30]);

const NOTIFY_ACTIONS = new Set([
  "settlement_recorded",
  "settlement_confirmed",
  "settlement_rejected",
  "settlement_cancelled",
  "settlement_reminded",
  "expense_created",
  "expense_updated",
  "expense_deleted",
  "expense_restored",
  "expense_flagged",
  "expense_flag_resolved",
  "member_added",
  "member_removed",
  "ownership_transferred",
  "group_locked",
  "group_unlocked",
  "balances_corrected",
]);

/* ------------------------------------------------------------------ */
/* Enqueue (inside transactions)                                       */
/* ------------------------------------------------------------------ */

const enqueue = async (session, records) => {
  const list = (Array.isArray(records) ? records : [records]).filter(Boolean);
  if (list.length === 0) return [];
  const now = new Date();
  return SplitOutbox.create(
    list.map((r) => ({ type: r.type, payload: r.payload || {}, group: r.group || null, runAt: r.runAt || now })),
    { session, ordered: true }
  );
};

/** Called by activity.record with the inserted activity documents. */
const enqueueForActivities = (session, activities) =>
  enqueue(
    session,
    activities.filter((a) => NOTIFY_ACTIONS.has(a.action)).map((a) => ({ type: "notify", group: a.group, payload: { activity: a._id } }))
  );

/** 3, 7 and 30 days after a settlement is recorded (backend architecture §6.5). */
const enqueueReminders = (session, settlement, from = new Date()) =>
  enqueue(
    session,
    REMINDER_DAYS.map((days, i) => ({
      type: "settlement_reminder",
      group: settlement.group,
      runAt: new Date(from.getTime() + days * DAY_MS),
      payload: { settlement: settlement._id, n: i + 1 },
    }))
  );

/* ------------------------------------------------------------------ */
/* Recipients                                                          */
/* ------------------------------------------------------------------ */

const col = (name) => mongoose.connection.collection(name);
const memberById = (group, id) => (group.members || []).find((m) => String(m._id) === String(id));
const registered = (m) => Boolean(m && m.user && !m.anonymized && m.status === "active");

/**
 * Who hears about an activity: member ids per action (never the actor).
 * Returns { members: [memberDoc], settlement, emailKind }.
 */
const recipientsFor = async (a, group) => {
  const ids = new Set();
  let settlement = null;
  let emailKind = null;
  const add = (id) => id && ids.add(String(id));
  switch (a.action) {
    case "settlement_recorded":
    case "settlement_reminded": {
      settlement = await col("split_settlements").findOne({ _id: a.target.id });
      if (settlement && settlement.status === "pending") {
        add(settlement.confirmerMember);
        emailKind = a.action === "settlement_recorded" ? "settlement_request" : "settlement_reminder";
      }
      break;
    }
    case "settlement_confirmed":
    case "settlement_rejected":
    case "settlement_cancelled": {
      settlement = await col("split_settlements").findOne({ _id: a.target.id });
      if (settlement) [settlement.payer, settlement.receiver, settlement.recordedByMember, settlement.requestedBy, settlement.confirmerMember].forEach(add);
      break;
    }
    case "expense_flagged": {
      const e = await col("split_expenses").findOne({ _id: a.target.id }, { projection: { createdByMember: 1 } });
      if (e) add(e.createdByMember);
      (group.members || []).filter((m) => m.role === "owner" || m.role === "admin").forEach((m) => add(m._id));
      break;
    }
    case "expense_flag_resolved": {
      const e = await col("split_expenses").findOne({ _id: a.target.id }, { projection: { dispute: 1 } });
      if (e && e.dispute) add(e.dispute.byMember);
      break;
    }
    case "member_added":
    case "member_removed":
    case "ownership_transferred":
      add(a.target && a.target.id);
      break;
    case "group_locked":
    case "group_unlocked":
    case "balances_corrected":
      (group.members || []).forEach((m) => add(m._id));
      break;
    default:
      (a.involvedMembers || []).forEach(add);
  }
  if (a.actorMember) ids.delete(String(a.actorMember));
  const members = [...ids].map((id) => memberById(group, id)).filter((m) => m && m.user && !m.anonymized && (m.status === "active" || a.action === "member_removed"));
  return { members, settlement, emailKind };
};

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

const upsertNotification = (source, { user, type, group, activity = null, settlement = null }) =>
  SplitNotification.collection.updateOne(
    { source, user },
    { $setOnInsert: { source, user, type, group, activity, settlement, readAt: null, createdAt: new Date() } },
    { upsert: true }
  );

const enqueueEmailOnce = (dedupeKey, payload, group) =>
  SplitOutbox.collection.updateOne(
    { "payload.dedupeKey": dedupeKey },
    { $setOnInsert: { type: "email", payload: { ...payload, dedupeKey }, group, runAt: new Date(), status: "pending", attempts: 0, lockedUntil: null, lockedBy: null, lastError: null, processedAt: null, createdAt: new Date() } },
    { upsert: true }
  );

const handleNotify = async (job) => {
  const a = await col("split_activities").findOne({ _id: job.payload.activity });
  if (!a) return;
  const group = await col("split_groups").findOne({ _id: a.group });
  if (!group) return;
  const { members, settlement, emailKind } = await recipientsFor(a, group);
  for (const m of members) {
    await upsertNotification(String(job._id), { user: m.user, type: a.action, group: group._id, activity: a._id, settlement: settlement ? settlement._id : null });
    if (emailKind) await enqueueEmailOnce(`${job._id}:${m.user}`, { kind: emailKind, user: m.user, group: group._id, settlement: settlement._id }, group._id);
  }
};

const handleReminder = async (job) => {
  const s = await col("split_settlements").findOne({ _id: job.payload.settlement });
  if (!s || s.status !== "pending") return; // nothing to remind about; never changes anything
  const group = await col("split_groups").findOne({ _id: s.group });
  const confirmer = group && memberById(group, s.confirmerMember);
  if (!registered(confirmer)) return; // placeholders can't be notified (C2)
  await upsertNotification(String(job._id), { user: confirmer.user, type: "settlement_reminder", group: group._id, settlement: s._id });
  await enqueueEmailOnce(`${job._id}:${confirmer.user}`, { kind: "settlement_reminder", user: confirmer.user, group: group._id, settlement: s._id }, group._id);
};

/** Effective preferences for a user (defaults when no document: C4, C14). */
const preferencesOf = async (userId) => {
  const doc = await SplitUserPreferences.findOne({ user: userId }).lean();
  return {
    dashboardCard: { visible: doc ? doc.dashboardCard.visible !== false : true, maskAmounts: Boolean(doc && doc.dashboardCard.maskAmounts) },
    email: { settlementConfirmations: Boolean(doc && doc.email.settlementConfirmations), reminders: Boolean(doc && doc.email.reminders) },
    defaultCurrency: (doc && doc.defaultCurrency) || "INR",
  };
};

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const clientUrl = () => (process.env.CLIENT_URL || "").replace(/\/+$/, "");

/** Builds { to, subject, html } or null when the email must not be sent. */
const composeEmail = async (payload) => {
  const base = clientUrl();
  if (!base) throw new Error("CLIENT_URL is not set");
  const group = await col("split_groups").findOne({ _id: payload.group });
  if (!group) return null;
  const groupName = escapeHtml(group.name);
  if (payload.kind === "invite") {
    const member = memberById(group, payload.member);
    // re-checked at send time: still an active placeholder with an email address
    if (!member || member.status !== "active" || member.user || member.anonymized || !member.email) return null;
    const inviter = memberById(group, payload.byMember);
    const link = `${base}/split/invite/${encodeURIComponent(payload.token)}`;
    return {
      to: member.email,
      subject: `You're invited to "${group.name}" on Daily Routine`,
      html: `<p>${escapeHtml((inviter && inviter.displayName) || "A member")} invited you to join the group <strong>${groupName}</strong> on Daily Routine to split expenses.</p><p><a href="${escapeHtml(link)}">Join the group</a> (the link works once and expires in 14 days).</p>`,
    };
  }
  const prefs = await preferencesOf(payload.user);
  const wanted = payload.kind === "settlement_request" ? prefs.email.settlementConfirmations : prefs.email.reminders;
  if (!wanted) return null; // opt-in checked at send time (C14)
  const s = await col("split_settlements").findOne({ _id: payload.settlement });
  if (!s || s.status !== "pending") return null;
  const user = await col("users").findOne({ _id: payload.user }, { projection: { email: 1 } });
  if (!user || !user.email) return null;
  const link = `${base}/dashboard/split/groups/${group._id}?tab=balances`;
  const what = s.kind === "waiver" ? "a request to forgive a debt" : s.kind === "reversal" ? "a request to undo a payment" : "a payment";
  return {
    to: user.email,
    subject: payload.kind === "settlement_reminder" ? `Reminder: please confirm in "${group.name}"` : `Please confirm ${what} in "${group.name}"`,
    html: `<p>Someone in <strong>${groupName}</strong> recorded ${what} that needs your confirmation.</p><p>Nothing changes until you confirm or reject it.</p><p><a href="${escapeHtml(link)}">Open Daily Routine</a></p><p style="color:#64748b;font-size:12px">You get these emails because you turned them on in Settings → Split &amp; Settle.</p>`,
  };
};

let mailer = null;
/** Test hook: replace the mail sender. */
const setMailerForTest = (fn) => {
  if (process.env.NODE_ENV !== "test") throw new Error("Test hook is only available in tests.");
  mailer = fn;
};
const send = (message) => (mailer ? mailer(message) : require("../../config/mail").sendEmail(message));

const handleEmail = async (job) => {
  const message = await composeEmail(job.payload);
  if (!message) return;
  await send(message);
};

const handleReceiptCleanup = async () => {
  await require("./receiptStorage").cleanup({ limit: 50 });
};

const HANDLERS = Object.freeze({ notify: handleNotify, settlement_reminder: handleReminder, email: handleEmail, receipt_cleanup: handleReceiptCleanup });
const overrides = new Map();
const handlerFor = (type) => overrides.get(type) || HANDLERS[type];
/** Test hook: replace one handler (null restores it). */
const setHandlerForTest = (type, fn) => {
  if (process.env.NODE_ENV !== "test") throw new Error("Test hook is only available in tests.");
  if (fn) overrides.set(type, fn);
  else overrides.delete(type);
};

module.exports = {
  NOTIFY_ACTIONS,
  REMINDER_DAYS,
  HANDLERS,
  handlerFor,
  setHandlerForTest,
  enqueue,
  enqueueForActivities,
  enqueueReminders,
  recipientsFor,
  preferencesOf,
  composeEmail,
  setMailerForTest,
};
