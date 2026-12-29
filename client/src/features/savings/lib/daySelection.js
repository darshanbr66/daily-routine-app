/**
 * What clicking a day does. The answer is one of:
 *   { saved: false }     a saved day is unsaved at once, never asked about
 *   { saved: true }      the year's first saved day is saved at once
 *   { savedDays: [36] }  other days are saved already: ask first
 */
export const clickDay = ({ entries }, day) => {
  if (entries[day - 1].saved) return { saved: false };

  const savedDays = entries
    .filter((entry) => entry.saved)
    .map((entry) => entry.day);
  return savedDays.length > 0 ? { savedDays } : { saved: true };
};

const MAX_NAMED_DAYS = 3;

const nameDays = (days) => {
  if (days.length > MAX_NAMED_DAYS) return `${days.length} other days`;
  const names = days.map((day) => `Day ${day}`);
  const last = names.pop();
  return names.length > 0 ? `${names.join(", ")} and ${last}` : last;
};

export const anotherDayQuestion = (savedDays, day) =>
  `You have already saved ${nameDays(savedDays)}. Do you also want to save Day ${day}?`;
