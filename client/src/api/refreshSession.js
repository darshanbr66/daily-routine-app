/**
 * One refresh request at a time, in this tab and across tabs.
 *
 * The server rotates the refresh token on every refresh, so two refreshes
 * sent with the same cookie can't both rotate it. Two layers prevent
 * that from signing anyone out:
 *
 *  - in this tab, session restore (run twice by React StrictMode in
 *    development) and the response interceptor share one request
 *  - across tabs, the Web Locks API lets one tab refresh at a time; the
 *    next tab then sends the cookie the first one received (all tabs
 *    share cookies), so its refresh succeeds too
 *
 * Browsers without Web Locks rely on the server's short grace period for
 * a just-rotated token.
 */
const LOCK_NAME = "daily-routine:auth-refresh";

let inflight = null;

const sendRefresh = (client) =>
  client.post("/auth/refresh").then((response) => response.data);

const withCrossTabLock = (task) =>
  typeof navigator !== "undefined" && navigator.locks?.request
    ? navigator.locks.request(LOCK_NAME, task)
    : task();

export const refreshSession = (client) => {
  if (!inflight) {
    inflight = withCrossTabLock(() => sendRefresh(client)).finally(() => {
      inflight = null;
    });
  }

  return inflight;
};
