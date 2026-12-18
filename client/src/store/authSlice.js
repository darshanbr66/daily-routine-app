import { createSlice } from "@reduxjs/toolkit";
import { tokenService } from "@/api/token.service";

const initialState = {
  user: JSON.parse(localStorage.getItem("user")) || null,

  accessToken:
    tokenService.getAccessToken(),

  isAuthenticated:
    !!tokenService.getAccessToken(),

  loading: false,

  initialized: false,

  /**
   * Set when the session could not be checked because the server was
   * unreachable or failing (not a 401). Stored tokens are kept; protected
   * pages show a "try again" screen instead of content or /login.
   */
  sessionError: null,

  // Bumped to re-run session restore (useInitializeAuth)
  restoreAttempt: 0,
};

const authSlice = createSlice({
  name: "auth",

  initialState,

  reducers: {
    loginSuccess: (state, action) => {
      state.user = action.payload.user;
      state.accessToken =
        action.payload.accessToken;

      state.isAuthenticated = true;

      state.initialized = true;

      state.sessionError = null;

      tokenService.setAccessToken(
        action.payload.accessToken
      );

      localStorage.setItem(
        "user",
        JSON.stringify(action.payload.user)
      );
    },

    setAccessToken: (
      state,
      action
    ) => {
      state.accessToken = action.payload;

      state.isAuthenticated = true;

      state.sessionError = null;

      tokenService.setAccessToken(
        action.payload
      );
    },

    setUser: (
      state,
      action
    ) => {
      state.user = action.payload;

      localStorage.setItem(
        "user",
        JSON.stringify(action.payload)
      );
    },

    setLoading: (
      state,
      action
    ) => {
      state.loading = action.payload;
    },

    initializeAuth: (
      state
    ) => {
      state.initialized = true;
    },

    /**
     * Session check failed for a non-auth reason (network, timeout, 5xx).
     * Nothing is deleted: the refresh cookie and stored token may still be
     * valid. Not authenticated in memory, so no protected content renders
     * until a retry succeeds.
     */
    sessionUnavailable: (
      state,
      action
    ) => {
      state.isAuthenticated = false;

      state.sessionError =
        action.payload ||
        "We couldn't reach the server to restore your session.";

      state.initialized = true;
    },

    retrySessionRestore: (state) => {
      state.sessionError = null;

      state.initialized = false;

      state.restoreAttempt += 1;
    },

    logout: (state) => {
      state.user = null;

      state.accessToken = null;

      state.isAuthenticated = false;

      state.loading = false;

      state.initialized = true;

      state.sessionError = null;

      tokenService.clear();

      localStorage.removeItem("user");
    },
  },
});

export const {
  loginSuccess,
  setAccessToken,
  setUser,
  setLoading,
  initializeAuth,
  sessionUnavailable,
  retrySessionRestore,
  logout,
} = authSlice.actions;

export default authSlice.reducer;