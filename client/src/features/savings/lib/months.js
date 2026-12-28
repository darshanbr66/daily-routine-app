import { savedAmountOf } from "./yearState.js";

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

/** First day number, target, saved and remaining for each month. */
export const buildMonths = (entries) => {
  const months = MONTHS.map((name) => ({
    name,
    firstDay: null,
    target: 0,
    saved: 0,
    remaining: 0,
  }));

  for (const entry of entries) {
    const month = months[Number(entry.date.slice(5, 7)) - 1];
    month.firstDay ??= entry.day;
    month.target += entry.amount;
    month.saved += savedAmountOf(entry);
    month.remaining = month.target - month.saved;
  }
  return months;
};

/** Index of the current month in India; January for any other year. */
export const currentMonth = (year, now = new Date()) => {
  const [thisYear, month] = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  })
    .format(now)
    .split("-")
    .map(Number);
  return thisYear === year ? month - 1 : 0;
};
