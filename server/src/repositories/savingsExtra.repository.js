const Account = require("../models/savings/SavingsExtraAccount");
const Transaction = require("../models/savings/SavingsExtraTransaction");

const getAccount = async (userId) => {
  return Account.findOne({ user: userId }).lean();
};

/**
 * Adds `delta` to the balance and takes the next sequence number.
 * Returns null, changing nothing, when the balance would go below zero.
 */
const changeBalance = async (userId, delta, session) => {
  return Account.findOneAndUpdate(
    { user: userId, ...(delta < 0 ? { balance: { $gte: -delta } } : {}) },
    { $inc: { balance: delta, seq: 1 } },
    { returnDocument: "after", upsert: delta > 0, session }
  ).lean();
};

const createTransaction = async (data, session) => {
  const [transaction] = await Transaction.create([data], { session });
  return transaction.toObject();
};

const getTransaction = async (userId, id, session) => {
  return Transaction.findOne({ user: userId, _id: id }).session(session).lean();
};

const findByRequestKey = async (userId, requestKey, session) => {
  return Transaction.findOne({ user: userId, requestKey })
    .session(session)
    .lean();
};

/** One day's transactions, or with day null the whole challenge's. */
const getDayTransactions = async (userId, challenge, day, session = null) => {
  return Transaction.find({
    user: userId,
    challenge,
    ...(day ? { day } : {}),
  })
    .sort({ seq: 1 })
    .session(session)
    .lean();
};

const getReversalsOf = async (userId, ids, session = null) => {
  return Transaction.find({
    user: userId,
    type: "reversal",
    reverses: { $in: ids },
  })
    .session(session)
    .lean();
};

const getTransactions = async (userId, { before, limit }) => {
  return Transaction.find({
    user: userId,
    ...(before ? { seq: { $lt: before } } : {}),
  })
    .sort({ seq: -1 })
    .limit(limit)
    .lean();
};

module.exports = {
  getAccount,
  changeBalance,
  createTransaction,
  getTransaction,
  findByRequestKey,
  getDayTransactions,
  getReversalsOf,
  getTransactions,
};
