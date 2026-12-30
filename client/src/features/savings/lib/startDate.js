/**
 * The last day of a challenge that starts on this date: 31 December of
 * the same year. Only a preview; the server works out its own.
 */
export const endDateOf = (startDate) => `${startDate.slice(0, 4)}-12-31`;

/** The date the picker opens with: today, or the first one allowed. */
export const suggestedStart = ({ today, plan }) =>
  plan.startDate ??
  (today < plan.minStartDate ? plan.minStartDate : today);

export const isAllowedStart = (date, { minStartDate, maxStartDate }) =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  date >= minStartDate &&
  date <= maxStartDate;
