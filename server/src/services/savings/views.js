const challenge = require("./challenge");

/**
 * What a day adds to the challenge: all of it once ticked, otherwise
 * only what Extra Savings has already put in. That money has left the
 * extra balance, so every rupee is counted in exactly one place.
 */
const savedAmountOf = (entry) =>
  entry.saved ? entry.amount : entry.extraAmount ?? 0;

/** Complete: the whole amount is there. Partly funded days are not. */
const isFullyFunded = (entry) =>
  Boolean(entry) && savedAmountOf(entry) >= entry.amount;

const summarize = (year, savedAmount, savedDays) => {
  const target = challenge.targetAmount(year);
  return {
    targetAmount: target,
    savedAmount,
    remainingAmount: target - savedAmount,
    totalDays: challenge.daysInYear(year),
    savedDays,
    // By amount, rounded down: never 100% before the last rupee
    percentage: Math.floor((savedAmount * 1000) / target) / 10,
  };
};

const entryView = (details, entry) => ({
  ...details,
  saved: Boolean(entry?.saved),
  savedAt: entry?.savedAt ?? null,
  extraAmount: entry?.extraAmount ?? 0,
});

module.exports = { savedAmountOf, isFullyFunded, summarize, entryView };
