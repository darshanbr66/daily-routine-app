/** The API is older than this page, e.g. while an update is going out. */
export class OutdatedApiError extends Error {
  constructor() {
    super("Savings is being updated. Please try again in a few minutes.");
    this.name = "OutdatedApiError";
  }
}

/**
 * Lets an answer with days through only if it says in which month their
 * money counts (`credits`, and `creditMonth` for new money). The page can
 * be deployed before the API. Without them the monthly totals can't be
 * worked out here, and treating them as empty would show wrong ones.
 */
export const requireCredits = (data) => {
  const entries = data.entries ?? (data.entry ? [data.entry] : []);
  if (
    entries.some((entry) => !Array.isArray(entry.credits)) ||
    (entries.length > 0 && !data.summary?.creditMonth)
  ) {
    throw new OutdatedApiError();
  }
  return data;
};
