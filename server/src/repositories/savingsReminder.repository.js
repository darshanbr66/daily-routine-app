const User = require("../models/User");
const Preference = require("../models/savings/SavingsReminderPreference");
const Reminder = require("../models/savings/SavingsReminder");

const DUPLICATE_KEY = 11000;

/** The unique index is the duplicate guard: it must exist before a claim. */
const ensureIndexes = async () => {
  await Promise.all([Preference.init(), Reminder.init()]);
};

/* Users */

const getRecipient = async (userId) => {
  return User.findById(userId)
    .select("firstName email isEmailVerified status")
    .lean();
};

/** Only while the account still has the address the code was sent to. */
const markEmailVerified = async (userId, email) => {
  const result = await User.updateOne(
    { _id: userId, email },
    { $set: { isEmailVerified: true } }
  );
  return result.matchedCount === 1;
};

/* Preferences */

const getPreference = async (userId) => {
  return Preference.findOne({ user: userId }).lean();
};

const savePreference = async (userId, changes) => {
  return Preference.findOneAndUpdate(
    { user: userId },
    { $set: changes },
    { returnDocument: "after", upsert: true, runValidators: true }
  ).lean();
};

/** Preferences whose reminder time has come today, in _id order. */
const getDuePreferences = async ({ year, date, time }, { afterId, limit }) => {
  return Preference.find({
    enabled: true,
    time: { $lte: time },
    year: { $in: [null, year] },
    $or: [{ pausedUntil: null }, { pausedUntil: { $lte: date } }],
    ...(afterId ? { _id: { $gt: afterId } } : {}),
  })
    .sort({ _id: 1 })
    .limit(limit)
    .lean();
};

/** Stores a new code unless one was sent after `sentBefore`. */
const startConfirmation = async (userId, confirmation, sentBefore) => {
  await savePreference(userId, {});
  const result = await Preference.updateOne(
    {
      user: userId,
      $or: [
        { confirmation: null },
        { "confirmation.sentAt": { $lte: sentBefore } },
      ],
    },
    { $set: { confirmation } }
  );
  return result.matchedCount === 1;
};

/** The unexpired code this ticket opens, if tries are left. */
const findByTicket = async (ticketHash, now, maxAttempts) => {
  const preference = await Preference.findOne({
    "confirmation.ticketHash": ticketHash,
    "confirmation.expiresAt": { $gt: now },
    "confirmation.attempts": { $lt: maxAttempts },
  }).lean();
  return preference?.confirmation ?? null;
};

/** Counts an attempt before the code is compared, so none is free. */
const useConfirmationAttempt = async (userId, now, maxAttempts) => {
  const preference = await Preference.findOneAndUpdate(
    {
      user: userId,
      "confirmation.expiresAt": { $gt: now },
      "confirmation.attempts": { $lt: maxAttempts },
    },
    { $inc: { "confirmation.attempts": 1 } },
    { returnDocument: "after" }
  ).lean();
  return preference?.confirmation ?? null;
};

const clearConfirmation = async (userId) => {
  await Preference.updateOne({ user: userId }, { $set: { confirmation: null } });
};

/* Delivery records */

/** Of these users, the ones with nothing (more) to send for the date now. */
const getHandledUsers = async (userIds, date, now) => {
  return Reminder.find({
    user: { $in: userIds },
    date,
    $nor: [{ status: "retry", nextAttemptAt: { $lte: now } }],
  }).distinct("user");
};

/**
 * Takes the right to send one reminder: creates its record, or takes over
 * one waiting for a retry. Returns null when another job has it or it is
 * already finished.
 */
const claimReminder = async ({ user, challenge, day, date, scheduledFor }, now) => {
  try {
    const created = await Reminder.create({
      user,
      challenge,
      day,
      date,
      scheduledFor,
      status: "sending",
      attempts: 1,
      lastAttemptAt: now,
    });
    return created.toObject();
  } catch (error) {
    if (error.code !== DUPLICATE_KEY) throw error;
  }
  return Reminder.findOneAndUpdate(
    { user, challenge, day, status: "retry", nextAttemptAt: { $lte: now } },
    {
      $set: { status: "sending", lastAttemptAt: now, nextAttemptAt: null },
      $inc: { attempts: 1 },
    },
    { returnDocument: "after" }
  ).lean();
};

const finishReminder = async (claimed, changes) => {
  await Reminder.updateOne(
    { _id: claimed._id, status: "sending", attempts: claimed.attempts },
    { $set: changes },
    { runValidators: true }
  );
};

/** Closes records a stopped job or an ended day left open. */
const closeStaleReminders = async ({ today, claimedBefore }) => {
  await Reminder.updateMany(
    { status: "sending", lastAttemptAt: { $lt: claimedBefore } },
    {
      $set: {
        status: "unknown",
        lastError: "The job stopped before the result was recorded.",
      },
    }
  );
  await Reminder.updateMany(
    { status: "retry", date: { $lt: today } },
    { $set: { status: "failed", nextAttemptAt: null } }
  );
};

module.exports = {
  ensureIndexes,
  getRecipient,
  markEmailVerified,
  getPreference,
  savePreference,
  getDuePreferences,
  startConfirmation,
  findByTicket,
  useConfirmationAttempt,
  clearConfirmation,
  getHandledUsers,
  claimReminder,
  finishReminder,
  closeStaleReminders,
};
