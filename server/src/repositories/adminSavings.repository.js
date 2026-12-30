const SavingsEvent = require("../models/savings/SavingsEvent");
const SavingsExtraTransaction = require("../models/savings/SavingsExtraTransaction");
const SavingsReminder = require("../models/savings/SavingsReminder");
const SavingsReminderPreference = require("../models/savings/SavingsReminderPreference");

/** What the Admin Portal reads of Savings, besides its own summaries. */
const readPage = async (Model, query, fields, sort, { page, limit }) => {
  const [items, total] = await Promise.all([
    Model.find(query)
      .select(fields)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Model.countDocuments(query),
  ]);
  return { items, total };
};

/** Marks what a later record took back. */
const markReversed = async (Model, user, { items, total }) => {
  const ids = items.map(({ _id }) => _id);
  const reversals = await Model.find({ user, reverses: { $in: ids } }).select("reverses").lean();
  const reversed = new Set(reversals.flatMap(({ reverses }) => [reverses].flat().map(String)));
  return {
    total,
    items: items.map((item) => ({ ...item, reversed: reversed.has(String(item._id)) })),
  };
};

const challengeHistory = async (user, { year, ...paging }) =>
  markReversed(
    SavingsEvent,
    user,
    await readPage(
      SavingsEvent,
      // "daily-savings-2027", or with a start date after it
      { user, ...(year ? { challenge: new RegExp(`^daily-savings-${year}(-|$)`) } : {}) },
      "day date amount extraAmount action at",
      { at: -1, _id: -1 },
      paging
    )
  );

const extraHistory = async (user, { year: _year, ...paging }) =>
  markReversed(
    SavingsExtraTransaction,
    user,
    await readPage(
      SavingsExtraTransaction,
      { user },
      "type amount balanceAfter challenge day date at",
      { seq: -1 },
      paging
    )
  );

const getReminderPreference = (user) =>
  SavingsReminderPreference.findOne({ user }).select("enabled time year pausedUntil").lean();

const getLastReminder = (user) =>
  SavingsReminder.findOne({ user })
    .select("date status attempts sentAt lastAttemptAt lastError")
    .sort({ date: -1 })
    .lean();

module.exports = { challengeHistory, extraHistory, getReminderPreference, getLastReminder };
