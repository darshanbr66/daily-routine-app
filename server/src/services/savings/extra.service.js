const extraRepository = require("../../repositories/savingsExtra.repository");
const savingsRepository = require("../../repositories/savings.repository");
const challenge = require("./challenge");
const { viewDay } = require("./credits");
const { post, conflict } = require("./extraLedger");
const { getPlan, lockForFirstEntry } = require("./plan.service");
const { runTransaction } = require("./transaction");
const { summarize } = require("./views");
const {
  parseYear,
  parseDay,
  parseAmount,
  parseRequestKey,
  parseId,
  parseLedgerQuery,
} = require("./validation");

/** Where the money came from and went: outside, Extra Savings or a day. */
const directionOf = ({ type, challenge: challengeId }) => {
  if (type === "deposit") {
    return { source: "outside", destination: "extra_savings" };
  }
  if (type === "allocation") {
    return { source: "extra_savings", destination: "day" };
  }
  return challengeId
    ? { source: "day", destination: "extra_savings" }
    : { source: "extra_savings", destination: "outside" };
};

const transactionView = (record, reversed = false) => ({
  id: String(record._id),
  type: record.type,
  ...directionOf(record),
  amount: record.amount,
  balanceAfter: record.balanceAfter,
  year: record.challenge ? challenge.yearOfChallenge(record.challenge) : null,
  day: record.day,
  date: record.date,
  reversed,
  at: record.at,
});

const getBalance = async (userId) => {
  const account = await extraRepository.getAccount(userId);
  return { balance: account?.balance ?? 0 };
};

const getTransactions = async (userId, query) => {
  const { limit, before } = parseLedgerQuery(query);
  const found = await extraRepository.getTransactions(userId, {
    before,
    limit: limit + 1,
  });
  const page = found.slice(0, limit);
  const reversals = await extraRepository.getReversalsOf(
    userId,
    page.map((record) => record._id)
  );
  const reversed = new Set(
    reversals.flatMap((record) => record.reverses.map(String))
  );

  return {
    items: page.map((record) =>
      transactionView(record, reversed.has(String(record._id)))
    ),
    nextCursor: found.length > limit ? String(page.at(-1).seq) : null,
  };
};

/** The transaction, with the balance and day as they are now. */
const resultView = async (userId, record, replayed = false) => {
  const data = {
    replayed,
    transaction: transactionView(record),
    ...(await getBalance(userId)),
  };
  if (!record.challenge) return data;

  const year = challenge.yearOfChallenge(record.challenge);
  const today = challenge.indiaNow();
  const [{ start }, entry, [totals]] = await Promise.all([
    getPlan(userId),
    savingsRepository.getEntry(userId, record.challenge, record.day, null),
    savingsRepository.getTotals(userId, record.challenge, today.date),
  ]);
  return {
    ...data,
    year,
    entry: await viewDay(userId, year, start, record.day, entry),
    summary: summarize(year, totals, today, start),
  };
};

/**
 * Runs `work` once per Idempotency-Key. A retry of the same request gets
 * the first one's transaction; the same key for something else is refused.
 */
const runOnce = async (userId, requestKey, expected, work) => {
  let replayed = false;
  const record = await runTransaction(async (session) => {
    const earlier = await extraRepository.findByRequestKey(
      userId,
      requestKey,
      session
    );
    replayed = Boolean(earlier);
    if (!earlier) return work(session);

    if (Object.keys(expected).some((key) => earlier[key] !== expected[key])) {
      const error = new Error(
        "This Idempotency-Key was already used for a different request."
      );
      error.status = 422;
      throw error;
    }
    return earlier;
  });
  return resultView(userId, record, replayed);
};

const deposit = async (userId, body, keyHeader) => {
  const amount = parseAmount(body);
  const requestKey = parseRequestKey(keyHeader);

  return runOnce(userId, requestKey, { type: "deposit", amount }, (session) =>
    post(session, {
      user: userId,
      delta: amount,
      type: "deposit",
      requestKey,
      at: new Date(),
    })
  );
};

/**
 * Moves money from Extra Savings to an unticked day. Part of the day's
 * amount is fine: the day keeps that money but stays unticked. It is
 * ticked, with its audit record, only when the full amount is reached.
 */
const allocate = async (userId, yearParam, dayParam, body, keyHeader) => {
  const plan = await getPlan(userId);
  const year = parseYear(yearParam, plan.start);
  const day = parseDay(dayParam, year, plan.start);
  const amount = parseAmount(body);
  const requestKey = parseRequestKey(keyHeader);
  const id = challenge.challengeId(year, plan.start);
  const details = challenge.dayDetails(year, day, plan.start);

  return runOnce(
    userId,
    requestKey,
    { type: "allocation", amount, challenge: id, day },
    async (session) => {
      const current = await savingsRepository.getEntry(
        userId,
        id,
        day,
        session
      );
      if (current?.saved) throw conflict("This day is already saved.");
      if (!current) await lockForFirstEntry(session, userId, plan);

      const extraAmount = (current?.extraAmount ?? 0) + amount;
      if (extraAmount > details.amount) {
        const needed = details.amount - (current?.extraAmount ?? 0);
        throw conflict(`This day needs only ${needed} more.`);
      }

      const now = new Date();
      const record = await post(session, {
        user: userId,
        delta: -amount,
        type: "allocation",
        challenge: id,
        day,
        date: details.date,
        requestKey,
        at: now,
      });

      const saved = extraAmount === details.amount;
      const state = {
        saved,
        savedAt: saved ? now : null,
        extraAmount,
        lastChangedAt: now,
      };
      const entry = current
        ? await savingsRepository.updateEntry(current, state, session)
        : await savingsRepository.createEntry(
            { user: userId, challenge: id, ...details, ...state, version: 1 },
            session
          );

      if (saved) {
        await savingsRepository.createEvent(
          {
            user: userId,
            challenge: id,
            ...details,
            extraAmount,
            action: "saved",
            version: entry.version,
            at: now,
          },
          session
        );
      }
      return record;
    }
  );
};

/**
 * Corrects a deposit, or an allocation to a day that is still unticked,
 * with an opposite transaction. A ticked day is corrected by unticking
 * it, which returns its money and records both changes.
 */
const reverse = async (userId, idParam) => {
  const id = parseId(idParam);

  const record = await runTransaction(async (session) => {
    const original = await extraRepository.getTransaction(userId, id, session);
    if (!original) {
      const error = new Error("Transaction not found.");
      error.status = 404;
      throw error;
    }
    if (original.type === "reversal") {
      throw conflict("A reversal can't be reversed.");
    }
    const [earlier] = await extraRepository.getReversalsOf(
      userId,
      [original._id],
      session
    );
    if (earlier) throw conflict("This was already reversed.");

    const now = new Date();
    const reversal = {
      user: userId,
      type: "reversal",
      reverses: [original._id],
      at: now,
    };
    if (original.type === "deposit") {
      return post(session, { ...reversal, delta: -original.amount });
    }

    const { challenge: challengeId, day, date, amount } = original;
    const entry = await savingsRepository.getEntry(
      userId,
      challengeId,
      day,
      session
    );
    if (entry.saved) {
      throw conflict(
        "This day is saved. Untick it in the chart to return the money."
      );
    }
    await savingsRepository.updateEntry(
      entry,
      { extraAmount: entry.extraAmount - amount, lastChangedAt: now },
      session
    );
    return post(session, {
      ...reversal,
      delta: amount,
      challenge: challengeId,
      day,
      date,
    });
  });

  return resultView(userId, record);
};

module.exports = {
  getBalance,
  getTransactions,
  deposit,
  allocate,
  reverse,
};
