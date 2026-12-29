const extraRepository = require("../../repositories/savingsExtra.repository");

/** 409: the request is fine, but the current state doesn't allow it. */
const conflict = (message) => {
  const error = new Error(message);
  error.status = 409;
  return error;
};

/**
 * The only way the extra balance changes: balance and ledger record
 * together, inside the caller's transaction. `delta` is +amount or
 * -amount. Refused when the balance is too low.
 */
const post = async (session, { user, delta, ...details }) => {
  const account = await extraRepository.changeBalance(user, delta, session);
  if (!account) {
    throw conflict("There isn't enough in Extra Savings for this.");
  }
  return extraRepository.createTransaction(
    {
      user,
      ...details,
      amount: Math.abs(delta),
      balanceAfter: account.balance,
      seq: account.seq,
    },
    session
  );
};

/** A day's allocations that haven't been reversed. */
const openAllocations = (records) => {
  const reversed = new Set(
    records.flatMap((record) => (record.reverses ?? []).map(String))
  );
  return records.filter(
    (record) =>
      record.type === "allocation" && !reversed.has(String(record._id))
  );
};

/**
 * Returns everything Extra Savings put into a day, as one reversal of
 * that day's open allocations. `entry` is the day before the change.
 */
const returnDay = async (session, entry, at) => {
  const { user, challenge, day, date, extraAmount } = entry;
  const records = await extraRepository.getDayTransactions(
    user,
    challenge,
    day,
    session
  );
  const open = openAllocations(records);

  // Never guess with money: a mismatch rolls the whole change back
  const total = open.reduce((sum, record) => sum + record.amount, 0);
  if (total !== extraAmount) {
    throw new Error(
      `[savings] Day ${challenge}/${day} doesn't match its ledger.`
    );
  }

  return post(session, {
    user,
    delta: extraAmount,
    type: "reversal",
    challenge,
    day,
    date,
    reverses: open.map((record) => record._id),
    at,
  });
};

module.exports = { post, openAllocations, returnDay, conflict };
