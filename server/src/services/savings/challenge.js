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

const DAY_MS = 24 * 60 * 60 * 1000;
const CHALLENGE_PREFIX = "daily-savings-";

const isLeapYear = (year) =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const daysInYear = (year) => (isLeapYear(year) ? 366 : 365);

const targetAmount = (year) => {
  const n = daysInYear(year);
  return (n * (n + 1)) / 2;
};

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

/** The current year in India, kept inside the supported range. */
const defaultYear = (now = new Date()) => {
  const year = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
    }).format(now)
  );
  return Math.min(Math.max(year, MIN_YEAR), MAX_YEAR);
};

module.exports = {
  MIN_YEAR,
  MAX_YEAR,
  isLeapYear,
  daysInYear,
  targetAmount,
  challengeId,
  yearOfChallenge,
  dayDetails,
  buildDays,
  defaultYear,
};
