import { tokenService } from "./token.service";
import { refreshSession } from "./refreshSession";
import { redactUrl } from "@/lib/redactUrl";
import { isAuthFailure } from "@/features/auth/lib/sessionRestore";

let isRefreshing = false;
let failedQueue = [];

const redirectToLogin = () => {
  console.log("[AUTH] Redirecting to login");

  tokenService.clear();

  window.location.href = "/login";
};

/**
 * Process queued requests
 */
const processQueue = (error, token = null) => {
  console.log(
    "[AUTH] Processing queue:",
    failedQueue.length,
    "requests"
  );

  failedQueue.forEach((promise) => {
    if (error) {
      promise.reject(error);
    } else {
      promise.resolve(token);
    }
  });

  failedQueue = [];
};

/**
 * Their 401s mean "wrong credentials" or "no session", not "access token
 * expired": never refresh or redirect for them; the caller shows the
 * message (e.g. "Invalid email or password").
 */
const AUTH_ENDPOINTS = [
  "/auth/refresh",
  "/auth/login",
  "/auth/register",
  "/auth/forgot-password",
  "/auth/reset-password",
];

/**
 * Setup Authentication Interceptors
 */
export const setupAuthInterceptor = (api) => {
  console.log(
    "[AUTH] Interceptor initialized"
  );

  /**
   * Refresh Access Token
   */
  const refreshAccessToken = async () => {
    console.log(
      "[AUTH] Starting refresh request..."
    );

    // Shared with session restore: never two refreshes at once
    const data = await refreshSession(api);

    console.log("[AUTH] Refresh successful");

    const accessToken =
      data.accessToken;

    tokenService.setAccessToken(
      accessToken
    );

    return accessToken;
  };

  /**
   * Request Interceptor
   */
  api.interceptors.request.use(
    (config) => {
      const accessToken =
        tokenService.getAccessToken();

      console.log(
        "[AUTH] Request:",
        config.method?.toUpperCase(),
        // Link tokens never reach the console
        redactUrl(config.url)
      );

      if (accessToken) {
        config.headers.Authorization =
          `Bearer ${accessToken}`;
      }

      return config;
    },
    (error) => {
      console.error(
        "[AUTH] Request Error:",
        error
      );

      return Promise.reject(error);
    }
  );

  /**
   * Response Interceptor
   */
  api.interceptors.response.use(
    (response) => {
      console.log(
        "[AUTH] Response:",
        response.status,
        redactUrl(response.config.url)
      );

      return response;
    },

    async (error) => {
      console.error(
        "[AUTH] Response Error:",
        error.response?.status,
        redactUrl(error.config?.url)
      );

      const originalRequest =
        error?.config;

      if (
        error.response?.status !== 401 ||
        originalRequest?._retry
      ) {
        console.log(
          "[AUTH] Not refreshing. Returning error."
        );

        return Promise.reject(error);
      }

      /**
       * Never refresh the refresh endpoint, and never redirect from
       * here: a 401 just means "no session". Session restore on page
       * load relies on this, so public pages (shared notes) and /login
       * keep working for signed-out visitors. A failed refresh during
       * a protected request still redirects (catch block below).
       */
      if (
        AUTH_ENDPOINTS.some((path) =>
          originalRequest.url?.includes(path)
        )
      ) {
        console.log(
          "[AUTH] Refresh endpoint failed."
        );

        return Promise.reject(error);
      }

      /**
       * Queue requests while refreshing
       */
      if (isRefreshing) {
        console.log(
          "[AUTH] Refresh already in progress. Queuing request."
        );

        return new Promise(
          (resolve, reject) => {
            failedQueue.push({
              resolve,
              reject,
            });
          }
        ).then((token) => {
          originalRequest.headers.Authorization =
            `Bearer ${token}`;

          return api(originalRequest);
        });
      }

      originalRequest._retry = true;

      isRefreshing = true;

      try {
        console.log(
          "[AUTH] Attempting token refresh..."
        );

        const newAccessToken =
          await refreshAccessToken();

        processQueue(
          null,
          newAccessToken
        );

        originalRequest.headers.Authorization =
          `Bearer ${newAccessToken}`;

        console.log(
          "[AUTH] Retrying original request:",
          redactUrl(originalRequest.url)
        );

        return api(originalRequest);
      } catch (refreshError) {
        console.error(
          "[AUTH] Refresh failed:",
          refreshError
        );

        processQueue(refreshError);

        /**
         * Only a genuine 401 from /auth/refresh ends the session. A
         * network error, timeout or 5xx fails this request (and the
         * queued ones) but keeps the session, so the next request or a
         * reload can recover. No retry here: no loop.
         */
        if (isAuthFailure(refreshError)) {
          redirectToLogin();
        }

        return Promise.reject(
          refreshError
        );
      } finally {
        isRefreshing = false;

        console.log(
          "[AUTH] Refresh cycle finished."
        );
      }
    }
  );
};