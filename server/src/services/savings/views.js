const challenge = require("./challenge");

/**
 * What a day adds to the challenge: all of it once ticked, otherwise
 * only what Extra Savings has already put in. That money has left the
 * extra balance, so every amount is counted in exactly one place.
 */
const savedAmountOf = (entry) =>
  entry.saved ? entry.amount : entry.extraAmount ?? 0;

/** Complete: the whole amount is there. Partly funded days are not. */
const isFullyFunded = (entry) =>
  Boolean(entry) && savedAmountOf(entry) >= entry.amount;

/** The same totals as savingsRepository.getTotals, from a year's entries. */
const totalsOf = (entries, today) => {
  const sum = (list, valueOf) =>
    list.reduce((total, entry) => total + valueOf(entry), 0);
  const due = entries.filter((entry) => entry.date <= today.date);
  return {
    savedAmount: sum(entries, savedAmountOf),
    savedDays: entries.filter((entry) => entry.saved).length,
    additionalAmount: sum(entries, (entry) => entry.additionalAmount ?? 0),
    dueSavedAmount: sum(due, savedAmountOf),
    dueSavedDays: due.filter((entry) => entry.saved).length,
  };
};

/**
 * Money added on top of the target is reported on its own: it neither
 * completes the challenge nor hides another day's outstanding amount.
 * Outstanding is what the days up to today still need; targets never move.
 */
const summarize = (year, totals, today, start) => {
  const {
    savedAmount = 0,
    savedDays = 0,
    additionalAmount = 0,
    dueSavedAmount = 0,
    dueSavedDays = 0,
  } = totals ?? {};
  const target = challenge.targetAmount(year, start);
  const dueDays = challenge.daysDue(year, today, start);
  return {
    targetAmount: target,
    savedAmount,
    remainingAmount: target - savedAmount,
    totalDays: challenge.daysInYear(year, start),
    savedDays,
    // By amount, rounded down: never 100% before the last one is in
    percentage: Math.floor((savedAmount * 1000) / target) / 10,
    additionalAmount,
    outstandingAmount: challenge.amountOfDays(dueDays) - dueSavedAmount,
    outstandingDays: dueDays - dueSavedDays,
    // The last day counted as outstanding
    today: today.date,
    // The month in which money saved now counts
    creditMonth: challenge.creditMonth(today.date, year, start),
  };
};

/**
 * One day. `amount` is its fixed target, and always equals
 * contributionAmount + extraAmount + outstandingAmount.
 */
const entryView = (details, entry) => {
  const saved = Boolean(entry?.saved);
  const extraAmount = entry?.extraAmount ?? 0;
  const contributionAmount = saved ? details.amount - extraAmount : 0;
  return {
    ...details,
    saved,
    savedAt: entry?.savedAt ?? null,
    // New money that went into the target
    contributionAmount,
    // Extra Savings that went into the target
    extraAmount,
    outstandingAmount: details.amount - contributionAmount - extraAmount,
    // On top of the target
    additionalAmount: entry?.additionalAmount ?? 0,
  };
};

module.exports = {
  savedAmountOf,
  isFullyFunded,
  totalsOf,
  summarize,
  entryView,
};
