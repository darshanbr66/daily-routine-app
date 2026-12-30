export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * The challenge's months in order: { key: "2027-02", name, firstDay, saved }.
 *
 * `saved` is the money recorded in that month, additional amounts
 * included, whichever days it is for (the server says which month, see
 * `credits`). A month outside the challenge, like the next January for
 * days caught up late, is listed only when it has money; its firstDay is
 * null.
 */
export const buildMonths = (entries) => {
  const year = entries[0].date.slice(0, 4);
  const months = new Map();

  const monthOf = (key, firstDay) => {
    if (!months.has(key)) {
      const name = MONTHS[Number(key.slice(5)) - 1];
      months.set(key, {
        key,
        name: key.startsWith(year) ? name : `${name} ${key.slice(0, 4)}`,
        firstDay,
        saved: 0,
      });
    }
    return months.get(key);
  };

  for (const { date, day } of entries) monthOf(date.slice(0, 7), day);
  for (const { month, amount } of entries.flatMap((entry) => entry.credits)) {
    monthOf(month, null).saved += amount;
  }
  return [...months.values()].sort((a, b) => a.key.localeCompare(b.key));
};

/** "January — ₹187 saved"; `money` formats the amount. */
export const describeMonth = ({ name, saved }, money) =>
  `${name} — ${money(saved)} saved`;

/** Index of the month `today` is in; the first if it isn't in any. */
export const currentMonth = (months, today) =>
  Math.max(
    months.findIndex(({ key }) => key === today.slice(0, 7)),
    0
  );
