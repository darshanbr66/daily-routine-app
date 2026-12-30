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

/** Asked whenever other days are saved, however long ago that was. */
export const ANOTHER_DAY_QUESTION =
  "You've already saved other days. Do you also want to save this additional amount?";
