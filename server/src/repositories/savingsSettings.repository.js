const SavingsSettings = require("../models/savings/SavingsSettings");

const getSettings = async (userId) => {
  return SavingsSettings.findOne({ user: userId }).lean();
};

const saveSettings = async (userId, changes) => {
  return SavingsSettings.findOneAndUpdate(
    { user: userId },
    { $set: changes },
    { returnDocument: "after", upsert: true, runValidators: true }
  ).lean();
};

module.exports = { getSettings, saveSettings };
