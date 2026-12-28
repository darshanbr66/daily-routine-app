/**
 * Returning to Savings after signing in, for the button in reminder
 * emails. Only the Savings page is ever produced, rebuilt from the
 * four-digit year alone, so nothing else in the address (another page, an
 * outside site) can become a redirect. The page itself checks that the
 * year is supported.
 */
const SAVINGS_PATH = "/dashboard/savings";

/** Where to return to from this location; null if it isn't Savings. */
export const savingsReturnPath = (location) => {
  if (
    typeof location?.pathname !== "string" ||
    location.pathname.replace(/\/$/, "") !== SAVINGS_PATH
  ) {
    return null;
  }
  const year = new URLSearchParams(location.search).get("year");
  return /^\d{4}$/.test(year ?? "")
    ? `${SAVINGS_PATH}?year=${year}`
    : SAVINGS_PATH;
};

/** The page to open after login, from the login page's router state. */
export const pathAfterLogin = (state) =>
  savingsReturnPath(state?.savingsLocation) ?? "/dashboard";
