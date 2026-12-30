const mongoose = require("mongoose");

const SavingsEntry = require("../models/savings/SavingsEntry");
const SavingsEvent = require("../models/savings/SavingsEvent");

const getEntries = async (userId, challenge) => {
  return SavingsEntry.find({ user: userId, challenge }).lean();
};

const getEntry = async (userId, challenge, day, session) => {
  return SavingsEntry.findOne({ user: userId, challenge, day })
    .session(session)
    .lean();
};

/** The entries of these { user, challenge, day }, where they exist. */
const getDayEntries = async (days) => {
  if (days.length === 0) return [];
  return SavingsEntry.find({
    $or: days.map(({ user, challenge, day }) => ({ user, challenge, day })),
  }).lean();
};

const createEntry = async (entryData, session) => {
  const [entry] = await SavingsEntry.create([entryData], { session });
  return entry.toObject();
};

const updateEntry = async (entry, changes, session) => {
  return SavingsEntry.findOneAndUpdate(
    { _id: entry._id, user: entry.user, version: entry.version },
    { $set: changes, $inc: { version: 1 } },
    { returnDocument: "after", runValidators: true, session }
  ).lean();
};

const createEvent = async (eventData, session) => {
  const [event] = await SavingsEvent.create([eventData], { session });
  return event.toObject();
};

const getEvent = async (userId, id, session) => {
  return SavingsEvent.findOne({ user: userId, _id: id })
    .session(session)
    .lean();
};

const findEventByRequestKey = async (userId, requestKey, session) => {
  return SavingsEvent.findOne({ user: userId, requestKey })
    .session(session)
    .lean();
};

/** The reversals of these additional transactions. */
const getEventReversals = async (userId, ids, session = null) => {
  return SavingsEvent.find({ user: userId, reverses: { $in: ids } })
    .session(session)
    .lean();
};

/**
 * A day's additional transactions and their reversals, oldest first; with
 * day null the whole challenge's.
 */
const getAdditionalEvents = async (userId, challenge, day) => {
  return SavingsEvent.find({
    user: userId,
    challenge,
    ...(day ? { day } : {}),
    action: { $in: ["additional", "additional_reversed"] },
  })
    .sort({ version: 1 })
    .lean();
};

/**
 * Totals per challenge; one challenge when given. An unticked day counts
 * only what Extra Savings has put in. The due totals are limited to days
 * up to `today` ("YYYY-MM-DD").
 */
const getTotals = async (userId, challenge = null, today = "") => {
  const funded = {
    $cond: ["$saved", "$amount", { $ifNull: ["$extraAmount", 0] }],
  };
  const isDue = { $lte: ["$date", today] };

  return SavingsEntry.aggregate([
    {
      $match: {
        // aggregate() doesn't cast strings to ObjectIds
        user: new mongoose.Types.ObjectId(String(userId)),
        ...(challenge ? { challenge } : {}),
      },
    },
    {
      $group: {
        _id: "$challenge",
        savedAmount: { $sum: funded },
        savedDays: { $sum: { $cond: ["$saved", 1, 0] } },
        additionalAmount: { $sum: { $ifNull: ["$additionalAmount", 0] } },
        dueSavedAmount: { $sum: { $cond: [isDue, funded, 0] } },
        dueSavedDays: {
          $sum: { $cond: [{ $and: [isDue, "$saved"] }, 1, 0] },
        },
      },
    },
    {
      $match: {
        $or: [{ savedAmount: { $gt: 0 } }, { additionalAmount: { $gt: 0 } }],
      },
    },
    { $sort: { _id: 1 } },
  ]);
};

const getEvents = async (userId, challenge, { day, action, cursor, limit }) => {
  return SavingsEvent.find({
    user: userId,
    challenge,
    ...(day ? { day } : {}),
    ...(action ? { action } : {}),
    ...(cursor
      ? {
          $or: [
            { at: { $lt: cursor.at } },
            { at: cursor.at, _id: { $lt: cursor.id } },
          ],
        }
      : {}),
  })
    .sort({ at: -1, _id: -1 })
    .limit(limit)
    .lean();
};

module.exports = {
  getEntries,
  getEntry,
  getDayEntries,
  createEntry,
  updateEntry,
  createEvent,
  getEvent,
  findEventByRequestKey,
  getEventReversals,
  getAdditionalEvents,
  getTotals,
  getEvents,
};
