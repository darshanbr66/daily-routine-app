import { formatLongDate } from "./format.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const isNextDay = (date, next) => Date.parse(next) - Date.parse(date) === DAY_MS;

/**
 * Days before today (the server's, in India) that aren't saved. Today
 * isn't pending yet, days ahead never are, and nothing but saving a day
 * takes it off the list.
 */
export const pendingDays = ({ entries, summary }) =>
  entries.filter((entry) => !entry.saved && entry.date < summary.today);

/** ["2027-01-21", "2027-01-22", "2027-01-25"] → [[21st, 22nd], [25th, 25th]] */
export const toRanges = (dates) => {
  const ranges = [];
  for (const date of dates) {
    const last = ranges.at(-1);
    if (last && isNextDay(last[1], date)) last[1] = date;
    else ranges.push([date, date]);
  }
  return ranges;
};

const MAX_RANGES = 3;

/**
 * What the header says, or null when nothing is pending:
 *   { title: "2 Days Pending", ranges: ["January 21 – January 22"], more: 0 }
 * `more` counts the ranges left out of a long list. Years are shown only
 * when some date isn't in the current one.
 */
export const describePending = (data) => {
  const dates = pendingDays(data).map((entry) => entry.date);
  if (dates.length === 0) return null;

  const thisYear = data.summary.today.slice(0, 4);
  const withYear = dates.some((date) => !date.startsWith(thisYear));
  const ranges = toRanges(dates);
  return {
    title: `${dates.length} ${dates.length === 1 ? "Day" : "Days"} Pending`,
    ranges: ranges
      .slice(0, MAX_RANGES)
      .map(([from, to]) =>
        from === to
          ? formatLongDate(from, withYear)
          : `${formatLongDate(from, withYear)} – ${formatLongDate(to, withYear)}`
      ),
    more: Math.max(ranges.length - MAX_RANGES, 0),
  };
};
