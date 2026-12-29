const savingsRepository = require("../../repositories/savings.repository");
const challenge = require("./challenge");
const { runTransaction } = require("./transaction");
const { returnDay } = require("./extraLedger");
const { summarize, totalsOf, entryView } = require("./views");
const {
  parseYear,
  parseDay,
  parseSaved,
  parseHistoryQuery,
  encodeCursor,
} = require("./validation");

/** Allowed range, the year to open first, and years with savings. */
const getYears = async (userId) => {
  const today = challenge.indiaNow();
  const totals = await savingsRepository.getTotals(userId, null, today.date);
  return {
    minYear: challenge.MIN_YEAR,
    maxYear: challenge.MAX_YEAR,
    defaultYear: challenge.defaultYear(),
    years: totals.map((t) => {
      const year = challenge.yearOfChallenge(t._id);
      return { year, ...summarize(year, t, today) };
    }),
  };
};

/** Every day of the year with its status. Reading never writes. */
const getYear = async (userId, yearParam) => {
  const year = parseYear(yearParam);
  const id = challenge.challengeId(year);
  const stored = await savingsRepository.getEntries(userId, id);
  const byDay = new Map(stored.map((entry) => [entry.day, entry]));

  const entries = challenge
    .buildDays(year)
    .map((details) => entryView(details, byDay.get(details.day)));
  const today = challenge.indiaNow();
  return {
    year,
    challenge: id,
    summary: summarize(year, totalsOf(entries, today), today),
    entries,
  };
};

/**
 * Sets one day to saved or unsaved, with its audit record, in one
 * transaction. Asking for the state it already has changes nothing and
 * records nothing, so retries and double clicks are harmless.
 *
 * Ticking a partly funded day saves the rest with new money. Unticking
 * returns whatever Extra Savings had put in, as a reversal in its ledger.
 * Additional transactions are separate: neither one touches them.
 */
const applyChange = (userId, id, details, saved) =>
  runTransaction(async (session) => {
    const current = await savingsRepository.getEntry(
      userId,
      id,
      details.day,
      session
    );
    if (Boolean(current?.saved) === saved) return { entry: current };

    const now = new Date();
    const extraAmount = current?.extraAmount ?? 0;
    const state = {
      saved,
      savedAt: saved ? now : null,
      extraAmount: saved ? extraAmount : 0,
      lastChangedAt: now,
    };
    const entry = current
      ? await savingsRepository.updateEntry(current, state, session)
      : await savingsRepository.createEntry(
          { user: userId, challenge: id, ...details, ...state, version: 1 },
          session
        );

    await savingsRepository.createEvent(
      {
        user: userId,
        challenge: id,
        ...details,
        extraAmount,
        action: saved ? "saved" : "unsaved",
        version: entry.version,
        at: now,
      },
      session
    );
    if (saved || extraAmount === 0) return { entry };

    await returnDay(session, current, now);
    return { entry, returnedToExtra: extraAmount };
  });

const setEntry = async (userId, yearParam, dayParam, body) => {
  const year = parseYear(yearParam);
  const day = parseDay(dayParam, year);
  const saved = parseSaved(body);
  const id = challenge.challengeId(year);
  const details = challenge.dayDetails(year, day);

  const { entry, returnedToExtra = 0 } = await applyChange(
    userId,
    id,
    details,
    saved
  );

  const today = challenge.indiaNow();
  const [totals] = await savingsRepository.getTotals(userId, id, today.date);
  return {
    year,
    entry: entryView(details, entry),
    returnedToExtra,
    summary: summarize(year, totals, today),
  };
};

const getHistory = async (userId, yearParam, query) => {
  const year = parseYear(yearParam);
  const { limit, day, action, cursor } = parseHistoryQuery(query, year);

  // One extra record tells whether there is another page
  const found = await savingsRepository.getEvents(
    userId,
    challenge.challengeId(year),
    { day, action, cursor, limit: limit + 1 }
  );
  const page = found.slice(0, limit);
  const reversals = await savingsRepository.getEventReversals(
    userId,
    page.map((event) => event._id)
  );
  const reversed = new Set(reversals.map((event) => String(event.reverses)));

  return {
    year,
    items: page.map((event) => ({
      id: String(event._id),
      day: event.day,
      date: event.date,
      amount: event.amount,
      extraAmount: event.extraAmount ?? 0,
      action: event.action,
      reversed: reversed.has(String(event._id)),
      at: event.at,
    })),
    nextCursor: found.length > limit ? encodeCursor(page.at(-1)) : null,
  };
};

module.exports = { getYears, getYear, setEntry, getHistory };
