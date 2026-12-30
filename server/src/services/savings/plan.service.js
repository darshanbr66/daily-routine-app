const planRepository = require("../../repositories/savingsPlan.repository");
const challenge = require("./challenge");
const { conflict } = require("./extraLedger");
const { runTransaction } = require("./transaction");
const { parseStartDate } = require("./validation");

/**
 * The user's challenge calendar:
 *   start   the chosen first day; null: 1 January
 *   end     31 December of the start's year
 *   locked  something was saved, so the start can't change any more
 *
 * Neither chosen nor locked: a start date must be chosen before saving.
 */
const getPlan = async (userId, session = null) => {
  const stored = await planRepository.getPlan(userId, session);
  const start = stored?.startDate ?? null;
  return {
    start,
    end: start && challenge.lastDate(challenge.yearOf(start)),
    locked:
      Boolean(stored?.lockedAt) ||
      (await planRepository.hasEntries(userId, session)),
  };
};

const planView = ({ start, end, locked }) => ({
  startDate: start,
  endDate: end,
  locked,
  needsStartDate: !start && !locked,
  minStartDate: challenge.MIN_START_DATE,
  maxStartDate: challenge.MAX_START_DATE,
});

/**
 * Call before creating an entry, in its transaction: the first one fixes
 * the start date. A change of the date at the same moment writes the same
 * document, so one of the two has to start again and sees the other.
 */
const lockForFirstEntry = async (session, userId, plan) => {
  if (plan.locked) return;
  if (!plan.start) {
    throw conflict("Choose the start date of your challenge first.");
  }
  if (!(await planRepository.lockPlan(userId, plan.start, new Date(), session))) {
    throw conflict("The start date was changed. Reload the page.");
  }
};

const setStartDate = async (userId, body) => {
  const startDate = parseStartDate(body);
  await runTransaction(async (session) => {
    if ((await getPlan(userId, session)).locked) {
      throw conflict("The start date can't be changed after the first saving.");
    }
    const endDate = challenge.lastDate(challenge.yearOf(startDate));
    await planRepository.savePlan(userId, { startDate, endDate }, session);
  });
};

module.exports = { getPlan, planView, lockForFirstEntry, setStartDate };
