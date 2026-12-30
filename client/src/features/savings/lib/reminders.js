import { formatChartDate } from "./format.js";

/** "09:00" → "9:00 AM", "21:30" → "9:30 PM" */
export const formatTime = (time) => {
  const [hours, minutes] = time.split(":");
  const hour = Number(hours);
  return `${hour % 12 || 12}:${minutes} ${hour < 12 ? "AM" : "PM"}`;
};

/** No code is sent to an address that turns out to be confirmed already. */
export const codeSentMessage = ({ emailVerified }) =>
  emailVerified
    ? "Your email is already confirmed."
    : "Code sent. Check your email.";

/** One line on what will happen, in order of what stops a reminder. */
export const reminderStatus = ({ enabled, emailVerified, pausedUntil, time, year }) => {
  if (!enabled) return "Off";
  if (!emailVerified) return "Confirm your email to start";
  if (pausedUntil) return `Paused until ${formatChartDate(pausedUntil)}`;
  return `On, ${formatTime(time)} IST${year ? `, ${year} only` : ""}`;
};
