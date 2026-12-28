/**
 * What a day adds to the challenge: all of it once ticked, otherwise
 * only what Extra Savings has already put in.
 */
export const savedAmountOf = (entry) =>
  entry.saved ? entry.amount : entry.extraAmount;

/** The year's data with one entry replaced and the summary updated. */
export const withEntry = (data, entry) => {
  if (!data || !entry) return data;

  const entries = data.entries.map((item) =>
    item.day === entry.day ? entry : item
  );
  const { targetAmount } = data.summary;
  const savedAmount = entries.reduce(
    (sum, item) => sum + savedAmountOf(item),
    0
  );

  return {
    ...data,
    entries,
    summary: {
      ...data.summary,
      savedAmount,
      remainingAmount: targetAmount - savedAmount,
      savedDays: entries.filter((item) => item.saved).length,
      percentage: Math.floor((savedAmount * 1000) / targetAmount) / 10,
    },
  };
};

/**
 * One day ticked or unticked, so the change shows at once; the server's
 * own data replaces it after the save. Unticking returns the Extra
 * Savings part, so it no longer belongs to the day.
 */
export const withDaySaved = (data, day, saved) => {
  const entry = data?.entries[day - 1];
  if (!entry || entry.saved === saved) return data;

  return withEntry(data, {
    ...entry,
    saved,
    savedAt: null,
    extraAmount: saved ? entry.extraAmount : 0,
  });
};

/** The year in the URL if it is supported, otherwise the default year. */
export const pickYear = (param, { minYear, maxYear, defaultYear }) => {
  const year = /^\d{4}$/.test(param ?? "") ? Number(param) : NaN;
  return year >= minYear && year <= maxYear ? year : defaultYear;
};
