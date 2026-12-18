import { useEffect } from "react";
import { useDispatch, useSelector } from "react-redux";

import {
  refresh,
  getCurrentUser,
} from "../api/auth.api";

import { restoreSession } from "../lib/sessionRestore";

import {
  setAccessToken,
  setUser,
  initializeAuth,
  sessionUnavailable,
  logout,
} from "@/store/authSlice";

/**
 * Restores the session on page load (and again on "Try again").
 *
 * Only a genuine 401 signs the user out. A network error, timeout or
 * 5xx keeps the stored session and shows a retry screen on protected
 * pages (see sessionRestore.js and ProtectedRoute).
 */
export const useInitializeAuth = () => {
  const dispatch = useDispatch();

  const restoreAttempt = useSelector(
    (state) => state.auth.restoreAttempt
  );

  useEffect(() => {
    let isMounted = true;

    const initialize = async () => {
      const result = await restoreSession({
        refresh,

        getCurrentUser: (accessToken) => {
          // /auth/me needs the new token attached by the interceptor
          dispatch(setAccessToken(accessToken));

          return getCurrentUser();
        },

        isCancelled: () => !isMounted,
      });

      if (!isMounted || result.status === "cancelled") return;

      if (result.status === "authenticated") {
        dispatch(setUser(result.user));
        dispatch(initializeAuth());
        return;
      }

      if (result.status === "unauthenticated") {
        // No valid refresh session: keep the user logged out
        dispatch(logout());
        return;
      }

      dispatch(sessionUnavailable());
    };

    initialize();

    return () => {
      isMounted = false;
    };
  }, [dispatch, restoreAttempt]);
};
