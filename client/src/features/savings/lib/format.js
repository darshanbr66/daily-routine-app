const rupees = new Intl.NumberFormat("en-IN");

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

/** 66795 → "Rs. 66,795" */
export const formatRupees = (amount) => `Rs. ${rupees.format(amount)}`;

/** Calendar date "2027-01-31" → "31-01-2027". No time zone involved. */
export const formatChartDate = (date) => date.split("-").reverse().join("-");

/** A UTC timestamp in Indian time, whatever the device's time zone. */
export const formatIst = (value) => `${istTime.format(new Date(value))} IST`;
