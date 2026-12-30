/**
 * Daily savings challenge calendar: the only place that turns a year and
 * a day number into a date, an amount or a target. Nothing here comes
 * from the client except the year and day, which are validated first.
 *
 * Dates are plain calendar dates ("YYYY-MM-DD") worked out in UTC, so
 * the server's own time zone can't shift them.
 *
 * `start` is the user's chosen first day, or null for 1 January. Every
 * challenge ends on 31 December. The first begins on the chosen day, so
 * it can be shorter than a year; those of later years on 1 January.
 */
const MIN_YEAR = 2027;
const MAX_YEAR = 2100;
const MIN_START_DATE = `${MIN_YEAR}-01-01`;
const MAX_START_DATE = `${MAX_YEAR}-12-31`;
const TIME_ZONE = "Asia/Kolkata";

const DAY_MS = 24 * 60 * 60 * 1000;
const CHALLENGE_PREFIX = "daily-savings-";

const toDate = (time) => new Date(time).toISOString().slice(0, 10);

const yearOf = (date) => Number(date.slice(0, 4));

/** The first day of a year's challenge, as a UTC time. */
const firstDay = (year, start) =>
  start && yearOf(start) === year ? Date.parse(start) : Date.UTC(year, 0, 1);

const lastDate = (year) => `${year}-12-31`;

/** Days in the year's challenge: 365 or 366, fewer after a later start. */
const daysInYear = (year, start = null) =>
  (Date.parse(lastDate(year)) - firstDay(year, start)) / DAY_MS + 1;

/** Days 1 to n together: 1 + 2 + … + n */
const amountOfDays = (n) => (n * (n + 1)) / 2;

const targetAmount = (year, start = null) =>
  amountOfDays(daysInYear(year, start));

/**
 * "daily-savings-2027", or "daily-savings-2027-01-05" when it doesn't
 * begin on 1 January: records of different calendars never mix.
 */
const challengeId = (year, start = null) => {
  const first = toDate(firstDay(year, start));
  return `${CHALLENGE_PREFIX}${first.endsWith("-01-01") ? year : first}`;
};

const yearOfChallenge = (challenge) =>
  Number(String(challenge).slice(CHALLENGE_PREFIX.length).slice(0, 4));

/** Day 60 of 2028 → { day: 60, date: "2028-02-29", amount: 60 } */
const dayDetails = (year, day, start = null) => ({
  day,
  date: toDate(firstDay(year, start) + (day - 1) * DAY_MS),
  // Day N saves N
  amount: day,
});

const buildDays = (year, start = null) =>
  Array.from({ length: daysInYear(year, start) }, (_, i) =>
    dayDetails(year, i + 1, start)
  );

const indiaClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Now in India: { year: 2027, day: 56, date: "2027-02-25", time: "09:00" } */
const indiaNow = (now = new Date()) => {
  const p = Object.fromEntries(
    indiaClock.formatToParts(now).map(({ type, value }) => [type, value])
  );
  const date = `${p.year}-${p.month}-${p.day}`;
  const year = Number(p.year);
  return {
    year,
    day: (Date.parse(date) - Date.UTC(year, 0, 1)) / DAY_MS + 1,
    date,
    time: `${p.hour}:${p.minute}`,
  };
};

/** "2027-12-31" + 1 → "2028-01-01" */
const addDays = (date, days) =>
  toDate(Date.parse(date) + days * DAY_MS);

/** The calendar date of a timestamp, in India. */
const indiaDate = (at) => indiaNow(new Date(at)).date;

/**
 * The month ("2027-02") in which money recorded on `date` counts: the one
 * it was recorded in, whichever day it is for. Before the challenge's year
 * it is the challenge's first month.
 */
const creditMonth = (date, year, start = null) =>
  (yearOf(date) < year ? toDate(firstDay(year, start)) : date).slice(0, 7);

/** How many of the challenge's days have come, `today` included. */
const daysDue = (year, today, start = null) => {
  const passed = (Date.parse(today.date) - firstDay(year, start)) / DAY_MS + 1;
  return Math.min(Math.max(passed, 0), daysInYear(year, start));
};

/** The first year with a challenge for this start date. */
const firstYear = (start) => (start ? yearOf(start) : MIN_YEAR);

/**
 * The challenge a date belongs to, and its day number there:
 * { year, day }, or null before the first and after the last challenge.
 */
const dayOn = (date, start = null) => {
  const year = yearOf(date);
  const day = (Date.parse(date) - firstDay(year, start)) / DAY_MS + 1;
  return year < firstYear(start) || year > MAX_YEAR || day < 1
    ? null
    : { year, day };
};

/** The year whose challenge is running, kept inside the supported range. */
const defaultYear = (now = new Date(), start = null) => {
  const { year } = indiaNow(now);
  return Math.min(Math.max(year, firstYear(start)), MAX_YEAR);
};

module.exports = {
  indiaDate,
  creditMonth,
  MIN_YEAR,
  MAX_YEAR,
  MIN_START_DATE,
  MAX_START_DATE,
  TIME_ZONE,
  yearOf,
  lastDate,
  daysInYear,
  amountOfDays,
  targetAmount,
  challengeId,
  yearOfChallenge,
  dayDetails,
  buildDays,
  indiaNow,
  addDays,
  daysDue,
  firstYear,
  dayOn,
  defaultYear,
};
