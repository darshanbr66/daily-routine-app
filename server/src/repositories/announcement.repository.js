const Announcement = require("../models/Announcement");
const Delivery = require("../models/AnnouncementDelivery");
const { OPEN_STATUSES } = require("../models/AnnouncementDelivery");
const User = require("../models/User");
const { escapeRegex } = require("./adminContent.repository");

const DUPLICATE_KEY = 11000;

/** The unique index is the duplicate guard: it must exist before sending. */
const ensureIndexes = () => Promise.all([Announcement.init(), Delivery.init()]);

/* Announcements */

const create = async (fields, session) => {
  const [created] = await Announcement.create([fields], { session });
  return created.toObject();
};

const get = (id, session = null) => Announcement.findById(id).session(session).lean();

const getEmail = async (id) =>
  (await Announcement.findById(id).select("subject +email").lean()) ?? null;

const list = async ({ page, limit, search, status }) => {
  const query = {
    ...(status ? { status } : {}),
    ...(search ? { subject: new RegExp(escapeRegex(search), "i") } : {}),
  };
  const [items, total] = await Promise.all([
    Announcement.find(query)
      .select("subject status audience.type scheduledAt completedAt createdAt updatedAt")
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Announcement.countDocuments(query),
  ]);
  return { items, total };
};

/** Changes it only while it matches `from`; null when it no longer does. */
const change = (id, from, changes, session = null) =>
  Announcement.findOneAndUpdate(
    { ...from, _id: id },
    { $set: changes },
    { returnDocument: "after", runValidators: true, session }
  ).lean();

const removeDraft = async (id, session) =>
  Announcement.findOneAndDelete({ _id: id, status: "draft" }, { session }).lean();

const isImageUsed = async (key) => Boolean(await Announcement.exists({ "blocks.key": key }));

/** Ready to be worked on, the longest waiting first. */
const getDue = (now) =>
  Announcement.find({
    $or: [{ status: "sending" }, { status: "scheduled", scheduledAt: { $lte: now } }],
  })
    .sort({ scheduledAt: 1, _id: 1 })
    .lean();

/* Deliveries */

/** One record per person; those who already have one keep it. */
const addRecipients = async (announcement, users) => {
  try {
    await Delivery.insertMany(
      users.map((user) => ({ announcement, user })),
      { ordered: false }
    );
  } catch (error) {
    const errors = error.writeErrors ?? [];
    if (error.code !== DUPLICATE_KEY || errors.some(({ code, err }) => (code ?? err?.code) !== DUPLICATE_KEY)) {
      throw error;
    }
  }
};

const countByStatus = async (announcements) => {
  const rows = await Delivery.aggregate([
    { $match: { announcement: { $in: announcements } } },
    { $group: { _id: { announcement: "$announcement", status: "$status" }, count: { $sum: 1 } } },
  ]);
  const counts = new Map(announcements.map((id) => [String(id), {}]));
  for (const { _id, count } of rows) counts.get(String(_id.announcement))[_id.status] = count;
  return counts;
};

const listDeliveries = async (announcement, { page, limit, status }) => {
  const query = { announcement, ...(status ? { status } : {}) };
  const [items, total] = await Promise.all([
    Delivery.find(query)
      .sort({ _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate({ path: "user", model: User, select: "firstName lastName email" })
      .lean(),
    Delivery.countDocuments(query),
  ]);
  return { items, total };
};

const nextDelivery = (announcement, now) =>
  Delivery.findOne({
    announcement,
    $or: [{ status: "pending" }, { status: "retry", nextAttemptAt: { $lte: now } }],
  })
    .sort({ _id: 1 })
    .lean();

/** Changes a delivery only while it is still as it was read. */
const changeDelivery = (delivery, changes) =>
  Delivery.findOneAndUpdate(
    { _id: delivery._id, status: delivery.status, attempts: delivery.attempts },
    { $set: changes },
    { returnDocument: "after", runValidators: true }
  ).lean();

const hasOpenDeliveries = async (announcement) =>
  Boolean(await Delivery.exists({ announcement, status: { $in: OPEN_STATUSES } }));

const cancelDeliveries = async (announcement, session = null) => {
  await Delivery.updateMany(
    { announcement, status: { $in: ["pending", "retry"] } },
    { $set: { status: "cancelled", nextAttemptAt: null } },
    { session }
  );
};

/** Emails attempted since a moment, for the hourly and daily limits. */
const countAttemptsSince = (since) => Delivery.countDocuments({ lastAttemptAt: { $gte: since } });

/** Claims a stopped job left behind: they may have been sent. */
const closeStale = async (claimedBefore) => {
  await Delivery.updateMany(
    { status: "sending", lastAttemptAt: { $lt: claimedBefore } },
    { $set: { status: "unknown", lastError: "The job stopped before the result was recorded." } }
  );
};

/** For the provider's events, which can arrive late or out of order. */
const applyEvent = (id, from, changes) =>
  Delivery.findOneAndUpdate(
    { _id: id, ...(from ? { status: { $in: from } } : {}) },
    { $set: changes },
    { returnDocument: "after" }
  ).lean();

module.exports = {
  ensureIndexes,
  create,
  get,
  getEmail,
  list,
  change,
  removeDraft,
  isImageUsed,
  getDue,
  addRecipients,
  countByStatus,
  listDeliveries,
  nextDelivery,
  changeDelivery,
  hasOpenDeliveries,
  cancelDeliveries,
  countAttemptsSince,
  closeStale,
  applyEvent,
};
