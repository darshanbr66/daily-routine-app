import { tokenService } from "./token.service";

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

    const response = await api.post(
      "/auth/refresh"
    );

    console.log(
      "[AUTH] Refresh successful",
      response.data
    );

    const accessToken =
      response.data.accessToken;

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
        config.url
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
        response.config.url
      );

      return response;
    },

    async (error) => {
      console.error(
        "[AUTH] Response Error:",
        error.response?.status,
        error.config?.url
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
       * Don't refresh refresh endpoint
       */
      if (
        originalRequest.url?.includes(
          "/auth/refresh"
        )
      ) {
        console.log(
          "[AUTH] Refresh endpoint failed."
        );

        redirectToLogin();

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
          originalRequest.url
        );

        return api(originalRequest);
      } catch (refreshError) {
        console.error(
          "[AUTH] Refresh failed:",
          refreshError
        );

        processQueue(refreshError);

        redirectToLogin();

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