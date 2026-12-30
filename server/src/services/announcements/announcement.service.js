const announcementRepository = require("../../repositories/announcement.repository");
const adminRepository = require("../../repositories/admin.repository");
// Called as mail.sendEmail(...) (the module exports an object)
const mail = require("../../config/mail");
const audit = require("../admin/audit");
const { runTransaction } = require("../admin/transaction");
const audience = require("./audience");
const { assertComplete } = require("./blocks");
const { imageBase, personalize, render } = require("./announcementEmail");
const sendingGate = require("./sendingGate");

const failure = (status, message, extra) =>
  Object.assign(new Error(message), { status, ...extra });

const notFound = () => failure(404, "Announcement not found.");

const load = async (id) => {
  const announcement = await announcementRepository.get(id);
  if (!announcement) throw notFound();
  return announcement;
};

const record = (actor, action, announcement, extra, session) =>
  audit.record(
    {
      actor,
      action: `announcement.${action}`,
      targetType: "announcement",
      targetId: announcement._id,
      targetName: announcement.subject,
      ...extra,
    },
    session
  );

const withProgress = async (announcement) => {
  const counts = await announcementRepository.countByStatus([announcement._id]);
  return { ...announcement, progress: counts.get(String(announcement._id)) };
};

const list = async (query) => {
  const { items, total } = await announcementRepository.list(query);
  const counts = await announcementRepository.countByStatus(items.map(({ _id }) => _id));
  return { total, items: items.map((item) => ({ ...item, progress: counts.get(String(item._id)) })) };
};

const get = async (id) => withProgress(await load(id));

const create = async (actor, draft) =>
  runTransaction(async (session) => {
    const created = await announcementRepository.create({ ...draft, createdBy: actor }, session);
    await record(actor, "created", created, {}, session);
    return { ...created, progress: {} };
  });

/** A change of status and its audit record; refused when it came too late. */
const transition = async (actor, id, { action, from, changes, refused, reason, after }) =>
  runTransaction(async (session) => {
    const before = await announcementRepository.get(id, session);
    if (!before) throw notFound();
    const changed = await announcementRepository.change(id, from, changes(before), session);
    if (!changed) throw failure(409, refused);
    if (after) await after(session);
    await record(
      actor,
      action,
      changed,
      before.status === changed.status
        ? {}
        : { before: before.status, after: changed.status, ...(reason ? { reason } : {}) },
      session
    );
    return changed;
  });

const edit = async (actor, id, draft) =>
  withProgress(
    await transition(actor, id, {
      action: "edited",
      from: { status: "draft" },
      changes: () => draft,
      refused: "Only drafts can be edited.",
    })
  );

const remove = async (actor, id) => {
  await load(id);
  await runTransaction(async (session) => {
    const removed = await announcementRepository.removeDraft(id, session);
    if (!removed) throw failure(409, "Only drafts can be deleted.");
    await record(actor, "deleted", removed, {}, session);
  });
};

/** `imageBase` lets the page load the images from where it reaches the API. */
const preview = async (id) => {
  const announcement = await load(id);
  return { subject: announcement.subject, imageBase: imageBase(), ...personalize(render(announcement)) };
};

const sendTest = async (actor, id) => {
  sendingGate.assertEnabled();
  const announcement = await load(id);
  assertComplete(announcement);
  const { email } = await adminRepository.getAccount(actor);
  try {
    await mail.sendEmail({
      to: email,
      subject: `[Test] ${announcement.subject}`,
      ...personalize(render(announcement)),
    });
  } catch (error) {
    console.error("[announcements] Test email failed:", mail.describeMailError(error));
    throw failure(503, "The test email could not be sent. Please try again later.", { expose: true });
  }
  await record(actor, "test_sent", announcement);
};

const getAudience = async (id, search) => {
  const announcement = await load(id);
  const selected = announcement.audience.type === "selected" ? announcement.audience.users : [];
  const [eligible, everyone, suggestions, accounts] = await Promise.all([
    audience.count(announcement.audience),
    audience.count({ type: "all" }),
    audience.suggest(search),
    adminRepository.getAccounts(selected),
  ]);
  const reachable = new Set();
  if (selected.length > 0) {
    for await (const page of audience.recipients(announcement.audience)) {
      for (const { _id } of page) reachable.add(String(_id));
    }
  }
  return {
    eligible,
    everyone,
    suggestions,
    selected: accounts.map((account) => ({
      ...audit.person(account),
      eligible: reachable.has(String(account._id)),
    })),
  };
};

const schedule = async (actor, id, scheduledAt) => {
  sendingGate.assertEnabled();
  const announcement = await load(id);
  if (announcement.status !== "draft") throw failure(409, "Only drafts can be scheduled.");
  assertComplete(announcement);
  if ((await audience.count(announcement.audience)) === 0) {
    throw failure(
      409,
      "Nobody in this audience can receive announcements yet. People turn on product updates in Settings."
    );
  }
  return withProgress(
    await transition(actor, id, {
      action: "scheduled",
      // The same draft as the one checked above
      from: { status: "draft", updatedAt: announcement.updatedAt },
      changes: () => ({
        status: "scheduled",
        scheduledAt: scheduledAt ?? new Date(),
        email: render(announcement),
        pauseReason: "",
      }),
      refused: "The draft was just changed. Check it and try again.",
      reason: scheduledAt ? `For ${scheduledAt.toISOString()}` : "Now",
    })
  );
};

const unschedule = async (actor, id) =>
  withProgress(
    await transition(actor, id, {
      action: "unscheduled",
      from: { status: "scheduled", startedAt: null },
      changes: () => ({ status: "draft", scheduledAt: null, email: null }),
      refused: "Only a scheduled announcement that hasn't started can become a draft again.",
    })
  );

const pause = async (actor, id) =>
  withProgress(
    await transition(actor, id, {
      action: "paused",
      from: { status: { $in: ["scheduled", "sending"] } },
      changes: () => ({ status: "paused", pauseReason: "" }),
      refused: "This announcement isn't scheduled or sending.",
    })
  );

const resume = async (actor, id) => {
  sendingGate.assertEnabled();
  return withProgress(
    await transition(actor, id, {
      action: "resumed",
      from: { status: "paused" },
      changes: ({ startedAt }) => ({
        status: startedAt ? "sending" : "scheduled",
        pauseReason: "",
        waitingUntil: null,
      }),
      refused: "This announcement isn't paused.",
    })
  );
};

const cancel = async (actor, id) =>
  withProgress(
    await transition(actor, id, {
      action: "cancelled",
      from: { status: { $in: ["scheduled", "sending", "paused"] } },
      changes: () => ({ status: "cancelled", waitingUntil: null }),
      refused: "This announcement can't be cancelled any more.",
      after: (session) => announcementRepository.cancelDeliveries(id, session),
    })
  );

const listDeliveries = async (id, query) => {
  await load(id);
  const { items, total } = await announcementRepository.listDeliveries(id, query);
  return {
    total,
    items: items.map((delivery) => ({
      id: String(delivery._id),
      user: audit.person(delivery.user),
      status: delivery.status,
      attempts: delivery.attempts,
      sentAt: delivery.sentAt,
      deliveredAt: delivery.deliveredAt,
      complainedAt: delivery.complainedAt,
      nextAttemptAt: delivery.nextAttemptAt,
      error: delivery.lastError,
    })),
  };
};

module.exports = {
  list,
  get,
  create,
  edit,
  remove,
  preview,
  sendTest,
  getAudience,
  schedule,
  unschedule,
  pause,
  resume,
  cancel,
  listDeliveries,
};
