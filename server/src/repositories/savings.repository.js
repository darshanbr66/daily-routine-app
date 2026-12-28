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

/** One day's entries of several users. */
const getDayEntries = async (userIds, challenge, day) => {
  return SavingsEntry.find({ user: { $in: userIds }, challenge, day }).lean();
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
  await SavingsEvent.create([eventData], { session });
};

/**
 * Saved amount and days per challenge; one challenge when given. An
 * unticked day counts only what Extra Savings has put in.
 */
const getTotals = async (userId, challenge = null) => {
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
        savedAmount: {
          $sum: {
            $cond: ["$saved", "$amount", { $ifNull: ["$extraAmount", 0] }],
          },
        },
        savedDays: { $sum: { $cond: ["$saved", 1, 0] } },
      },
    },
    { $match: { savedAmount: { $gt: 0 } } },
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
  getTotals,
  getEvents,
};
