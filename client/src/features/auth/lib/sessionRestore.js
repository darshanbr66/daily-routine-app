/**
 * Session restore on page load, and how refresh failures are judged.
 *
 * Only a genuine 401 from the server means "this browser has no valid
 * session": the refresh cookie is missing, expired, revoked or replayed.
 * Anything else (no response at all, a timeout, a 5xx, a 429, a proxy
 * error) says nothing about the session, so it must never sign the user
 * out or delete tokens; the caller shows a "try again" state instead.
 *
 * Dependency-free so it runs under `node --test`.
 */

/** A real authentication answer from the server, not a transport failure. */
export const isAuthFailure = (error) => error?.response?.status === 401;

/**
 * Retries for transient failures, kept short on purpose: if the server
 * rotated the refresh token but the response was lost, a retry within
 * the server's 30-second grace period still succeeds.
 */
export const DEFAULT_RETRY_DELAYS_MS = [1000, 3000];

const defaultSleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Refresh the access token, then load the user.
 *
 * Resolves (never rejects) with one of:
 *   { status: "authenticated", accessToken, user }
 *   { status: "unauthenticated" }       genuine 401: clear the session
 *   { status: "unavailable", error }    transient: keep stored state
 *
 * `refresh` must be the shared single-flight refresh (refreshSession), so
 * a retry here never races another refresh in this tab or another tab.
 */
export const restoreSession = async ({
  refresh,
  getCurrentUser,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  sleep = defaultSleep,
  isCancelled = () => false,
}) => {
  let lastError = null;

  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    if (attempt > 0) {
      await sleep(retryDelaysMs[attempt - 1]);
    }

    if (isCancelled()) {
      return { status: "cancelled" };
    }

    try {
      const refreshed = await refresh();

      if (!refreshed?.accessToken) {
        // A 2xx without a token is a broken response, not a sign-out
        throw new Error("Refresh response has no access token.");
      }

      const current = await getCurrentUser(refreshed.accessToken);

      return {
        status: "authenticated",
        accessToken: refreshed.accessToken,
        user: current?.user ?? null,
      };
    } catch (error) {
      if (isAuthFailure(error)) {
        return { status: "unauthenticated" };
      }

      lastError = error;
    }
  }

  return { status: "unavailable", error: lastError };
};
