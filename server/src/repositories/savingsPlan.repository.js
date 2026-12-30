const SavingsEntry = require("../models/savings/SavingsEntry");
const SavingsPlan = require("../models/savings/SavingsPlan");

const getPlan = async (userId, session = null) => {
  return SavingsPlan.findOne({ user: userId }).session(session).lean();
};

const getPlans = async (userIds) => {
  return SavingsPlan.find({ user: { $in: userIds } }).lean();
};

/** Entries are never deleted, so this stays true after the first one. */
const hasEntries = async (userId, session = null) => {
  return Boolean(await SavingsEntry.exists({ user: userId }).session(session));
};

const savePlan = async (userId, { startDate, endDate }, session) => {
  return SavingsPlan.findOneAndUpdate(
    { user: userId },
    { $set: { startDate, endDate } },
    { returnDocument: "after", upsert: true, runValidators: true, session }
  ).lean();
};

/** False if the start date is no longer `startDate`. */
const lockPlan = async (userId, startDate, at, session) => {
  const result = await SavingsPlan.updateOne(
    { user: userId, startDate },
    { $set: { lockedAt: at } },
    { session }
  );
  return result.matchedCount === 1;
};

module.exports = { getPlan, getPlans, hasEntries, savePlan, lockPlan };
