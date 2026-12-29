/**
 * Daily savings challenge calendar: the only place that turns a year and
 * a day number into a date, an amount or a target. Nothing here comes
 * from the client except the year and day, which are validated first.
 *
 * Dates are plain calendar dates ("YYYY-MM-DD") worked out in UTC, so
 * the server's own time zone can't shift them.
 */
const MIN_YEAR = 2027;
const MAX_YEAR = 2100;
const TIME_ZONE = "Asia/Kolkata";

const DAY_MS = 24 * 60 * 60 * 1000;
const CHALLENGE_PREFIX = "daily-savings-";

const isLeapYear = (year) =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const daysInYear = (year) => (isLeapYear(year) ? 366 : 365);

/** Days 1 to n together: ₹1 + ₹2 + … + ₹n */
const amountOfDays = (n) => (n * (n + 1)) / 2;

const targetAmount = (year) => amountOfDays(daysInYear(year));

const challengeId = (year) => `${CHALLENGE_PREFIX}${year}`;

const yearOfChallenge = (challenge) =>
  Number(String(challenge).slice(CHALLENGE_PREFIX.length));

/** Day 60 of 2028 → { day: 60, date: "2028-02-29", amount: 60 } */
const dayDetails = (year, day) => ({
  day,
  date: new Date(Date.UTC(year, 0, 1) + (day - 1) * DAY_MS)
    .toISOString()
    .slice(0, 10),
  // Whole rupees: day N saves ₹N
  amount: day,
});

const buildDays = (year) =>
  Array.from({ length: daysInYear(year) }, (_, i) => dayDetails(year, i + 1));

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
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

/** How many of the year's days have come, `today` included. */
const daysDue = (year, today) => {
  if (year < today.year) return daysInYear(year);
  return year === today.year ? today.day : 0;
};

/** The current year in India, kept inside the supported range. */
const defaultYear = (now = new Date()) => {
  const { year } = indiaNow(now);
  return Math.min(Math.max(year, MIN_YEAR), MAX_YEAR);
};

module.exports = {
  MIN_YEAR,
  MAX_YEAR,
  TIME_ZONE,
  isLeapYear,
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
  defaultYear,
};
