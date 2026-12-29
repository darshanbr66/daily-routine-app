/**
 * Keys carry the user, because the query cache outlives a logout in the
 * same tab, and the year, so each year's data stays separate.
 */
export const savingsKeys = {
  years: (userId) => ["savings", userId, "years"],
  year: (userId, year) => ["savings", userId, "year", year],
  // Without a day: every day of that year (to refresh them)
  day: (userId, year, day) => [
    "savings",
    userId,
    "day",
    year,
    ...(day ? [day] : []),
  ],
  // Without filters: every filtered list of that year (to refresh them)
  history: (userId, year, filters) => [
    "savings",
    userId,
    "history",
    year,
    ...(filters ? [filters] : []),
  ],
  extra: (userId) => ["savings", userId, "extra"],
  extraBalance: (userId) => ["savings", userId, "extra", "balance"],
  reminders: (userId) => ["savings", userId, "reminders"],
  extraTransactions: (userId) => ["savings", userId, "extra", "ledger"],
};
