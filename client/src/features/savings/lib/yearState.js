/**
 * What a day adds to the challenge: all of it once ticked, otherwise
 * only what Extra Savings has already put in.
 */
export const savedAmountOf = (entry) =>
  entry.saved ? entry.amount : entry.extraAmount;

/**
 * Days up to today (the server's, in India) that aren't fully funded,
 * oldest first. Days ahead aren't due yet.
 */
export const outstandingDays = ({ entries, summary }) =>
  entries.filter(
    (entry) => !entry.saved && entry.date <= summary.today
  );

/** The year's data with one entry replaced and the summary updated. */
export const withEntry = (data, entry) => {
  if (!data || !entry) return data;

  const entries = data.entries.map((item) =>
    item.day === entry.day ? entry : item
  );
  const { targetAmount } = data.summary;
  const sum = (list, valueOf) =>
    list.reduce((total, item) => total + valueOf(item), 0);
  const savedAmount = sum(entries, savedAmountOf);
  const outstanding = outstandingDays({ ...data, entries });

  return {
    ...data,
    entries,
    summary: {
      ...data.summary,
      savedAmount,
      remainingAmount: targetAmount - savedAmount,
      savedDays: entries.filter((item) => item.saved).length,
      percentage: Math.floor((savedAmount * 1000) / targetAmount) / 10,
      additionalAmount: sum(entries, (item) => item.additionalAmount),
      outstandingAmount: sum(outstanding, (item) => item.outstandingAmount),
      outstandingDays: outstanding.length,
    },
  };
};

/**
 * One day ticked or unticked, so the change shows at once; the server's
 * own data replaces it after the save. Unticking returns the Extra
 * Savings part, so it no longer belongs to the day; additional amounts
 * stay as they are. New money counts in the current month.
 */
export const withDaySaved = (data, day, saved) => {
  const entry = data?.entries[day - 1];
  if (!entry || entry.saved === saved) return data;

  const extraAmount = saved ? entry.extraAmount : 0;
  const contributionAmount = saved ? entry.amount - extraAmount : 0;
  return withEntry(data, {
    ...entry,
    saved,
    savedAt: null,
    extraAmount,
    contributionAmount,
    outstandingAmount: saved ? 0 : entry.amount,
    credits: saved
      ? [
          ...entry.credits,
          {
            type: "contribution",
            month: data.summary.creditMonth,
            amount: contributionAmount,
          },
        ]
      : entry.credits.filter(({ type }) => type === "additional"),
  });
};

/** The year in the URL if it is supported, otherwise the default year. */
export const pickYear = (param, { minYear, maxYear, defaultYear }) => {
  const year = /^\d{4}$/.test(param ?? "") ? Number(param) : NaN;
  return year >= minYear && year <= maxYear ? year : defaultYear;
};
