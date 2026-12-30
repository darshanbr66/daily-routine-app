const numbers = new Intl.NumberFormat("en-IN");

const istTime = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

/** 66795 → "66,795": the chart's plain numbers, without a currency. */
export const formatAmount = (amount) => numbers.format(amount);

/** Calendar date "2027-01-31" → "31-01-2027". No time zone involved. */
export const formatChartDate = (date) => date.split("-").reverse().join("-");

const longDate = (withYear) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    day: "numeric",
    month: "long",
    ...(withYear ? { year: "numeric" } : {}),
  });
const longDates = { true: longDate(true), false: longDate(false) };

/** Calendar date "2027-01-21" → "January 21" or "January 21, 2027". */
export const formatLongDate = (date, withYear = false) =>
  longDates[withYear].format(Date.parse(date));

/** A UTC timestamp in Indian time, whatever the device's time zone. */
export const formatIst = (value) => `${istTime.format(new Date(value))} IST`;
