/**
 * What clicking days and the "Already saved" dialog do. The dialog is
 * null (closed) or { year, day, step }: "confirm" asks, "amount" takes
 * the amount. Nothing here sends anything.
 */

/** An unsaved day is saved at once; a saved one is only asked about. */
export const clickDay = (year, day, isSaved) =>
  isSaved
    ? { save: null, dialog: { year, day, step: "confirm" } }
    : { save: day, dialog: null };

export const answerYes = (dialog) => dialog && { ...dialog, step: "amount" };

/**
 * The day the dialog is about, or null when it has nothing to show: it is
 * closed, the page went to another year, or the day is no longer saved.
 */
export const dialogEntry = (dialog, data) => {
  if (!dialog || dialog.year !== data.year) return null;
  const entry = data.entries[dialog.day - 1];
  return entry?.saved ? entry : null;
};
