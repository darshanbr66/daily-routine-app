const extraRepository = require("../../repositories/savingsExtra.repository");
const savingsRepository = require("../../repositories/savings.repository");
const challenge = require("./challenge");
const { openAdditional, viewDay } = require("./credits");
const { conflict, openAllocations } = require("./extraLedger");
const { getPlan } = require("./plan.service");
const { runTransaction } = require("./transaction");
const { entryView, summarize } = require("./views");
const {
  parseYear,
  parseDay,
  parseAmount,
  parseRequestKey,
  parseId,
} = require("./validation");

/**
 * More money for a day that is already saved. Every addition is its own
 * record in the audit log and stays apart from the day's target, so it
 * never changes the target, the tick or the Extra Savings balance.
 */

/** The record, with its day and year as they are now. */
const resultView = async (userId, record, replayed = false) => {
  const year = challenge.yearOfChallenge(record.challenge);
  const today = challenge.indiaNow();
  const [{ start }, entry, [totals]] = await Promise.all([
    getPlan(userId),
    savingsRepository.getEntry(userId, record.challenge, record.day, null),
    savingsRepository.getTotals(userId, record.challenge, today.date),
  ]);
  return {
    replayed,
    transaction: {
      id: String(record._id),
      type: record.action,
      amount: record.amount,
      at: record.at,
    },
    year,
    entry: await viewDay(userId, year, start, record.day, entry),
    summary: summarize(year, totals, today, start),
  };
};

/**
 * Done once per Idempotency-Key: a retry gets the first one's record, and
 * the same key for something else is refused.
 */
const add = async (userId, yearParam, dayParam, body, keyHeader) => {
  const { start } = await getPlan(userId);
  const year = parseYear(yearParam, start);
  const day = parseDay(dayParam, year, start);
  const amount = parseAmount(body);
  const requestKey = parseRequestKey(keyHeader);
  const id = challenge.challengeId(year, start);

  let replayed = false;
  const record = await runTransaction(async (session) => {
    const earlier = await savingsRepository.findEventByRequestKey(
      userId,
      requestKey,
      session
    );
    replayed = Boolean(earlier);
    if (earlier) {
      if (
        earlier.challenge === id &&
        earlier.day === day &&
        earlier.amount === amount
      ) {
        return earlier;
      }
      const error = new Error(
        "This Idempotency-Key was already used for a different request."
      );
      error.status = 422;
      throw error;
    }

    const current = await savingsRepository.getEntry(userId, id, day, session);
    if (!current?.saved) {
      throw conflict("This day isn't saved yet. Save it first.");
    }

    const now = new Date();
    const entry = await savingsRepository.updateEntry(
      current,
      {
        additionalAmount: (current.additionalAmount ?? 0) + amount,
        lastChangedAt: now,
      },
      session
    );
    return savingsRepository.createEvent(
      {
        user: userId,
        challenge: id,
        day,
        date: current.date,
        amount,
        action: "additional",
        requestKey,
        version: entry.version,
        at: now,
      },
      session
    );
  });
  return resultView(userId, record, replayed);
};

/**
 * Corrects an addition with an opposite record; the original stays. Works
 * whether or not the day is still saved.
 */
const reverse = async (userId, idParam) => {
  const id = parseId(idParam);

  const record = await runTransaction(async (session) => {
    const original = await savingsRepository.getEvent(userId, id, session);
    if (original?.action !== "additional") {
      const error = new Error("Transaction not found.");
      error.status = 404;
      throw error;
    }
    const [earlier] = await savingsRepository.getEventReversals(
      userId,
      [original._id],
      session
    );
    if (earlier) throw conflict("This was already reversed.");

    const { challenge: challengeId, day, date, amount } = original;
    const current = await savingsRepository.getEntry(
      userId,
      challengeId,
      day,
      session
    );
    const now = new Date();
    const entry = await savingsRepository.updateEntry(
      current,
      {
        additionalAmount: current.additionalAmount - amount,
        lastChangedAt: now,
      },
      session
    );
    return savingsRepository.createEvent(
      {
        user: userId,
        challenge: challengeId,
        day,
        date,
        amount,
        action: "additional_reversed",
        reverses: original._id,
        version: entry.version,
        at: now,
      },
      session
    );
  });
  return resultView(userId, record);
};

/**
 * One day with the transactions that make up its money now; reversed
 * ones are only in the history.
 */
const getDay = async (userId, yearParam, dayParam) => {
  const { start } = await getPlan(userId);
  const year = parseYear(yearParam, start);
  const day = parseDay(dayParam, year, start);
  const id = challenge.challengeId(year, start);

  const [stored, allocations, additional] = await Promise.all([
    savingsRepository.getEntry(userId, id, day, null),
    extraRepository.getDayTransactions(userId, id, day, null),
    savingsRepository.getAdditionalEvents(userId, id, day),
  ]);
  const entry = entryView(challenge.dayDetails(year, day, start), stored);

  const transactions = [
    ...openAllocations(allocations).map((record) => ({
      id: String(record._id),
      type: "allocation",
      source: "extra_savings",
      amount: record.amount,
      at: record.at,
    })),
    ...(entry.contributionAmount > 0
      ? [
          {
            id: "contribution",
            type: "contribution",
            source: "outside",
            amount: entry.contributionAmount,
            at: entry.savedAt,
          },
        ]
      : []),
    ...openAdditional(additional).map((event) => ({
      id: String(event._id),
      type: "additional",
      source: "outside",
      amount: event.amount,
      at: event.at,
    })),
  ];

  return {
    year,
    entry,
    transactions,
    totalAmount: transactions.reduce((sum, item) => sum + item.amount, 0),
  };
};

module.exports = { add, reverse, getDay };
