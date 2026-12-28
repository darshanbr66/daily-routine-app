import { useEffect, useRef } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";

import LoadingState from "@/components/common/LoadingState";
import { retrySessionRestore } from "@/store/authSlice";

function ProtectedRoute({
  children,
  allowedRoles,
}) {
  const dispatch = useDispatch();

  const {
    isAuthenticated,
    initialized,
    sessionError,
    user,
  } = useSelector((state) => state.auth);

  /**
   * Someone who arrives signed out is brought back after signing in (see
   * savingsReturnPath); someone who signs out here is not.
   */
  const location = useLocation();
  const wasSignedIn = useRef(false);
  useEffect(() => {
    if (initialized && isAuthenticated) wasSignedIn.current = true;
  }, [initialized, isAuthenticated]);

  if (!initialized) {
    return (
      <LoadingState message="Restoring your session..." />
    );
  }

  /**
   * The session couldn't be checked (server unreachable or failing):
   * not a sign-out, so offer a retry instead of /login, and never
   * render protected content unverified.
   */
  if (sessionError) {
    return (
      <div
        role="alert"
        className="flex min-h-[300px] items-center justify-center p-6"
      >
        <div className="flex max-w-sm flex-col items-center gap-4 text-center">
          <p className="text-sm text-muted-foreground">
            {sessionError} Check your connection and try again.
          </p>

          <button
            type="button"
            className="min-h-11 rounded-md bg-primary px-4 font-semibold text-primary-foreground"
            onClick={() => dispatch(retrySessionRestore())}
          >
            Try again
          </button>

          <Link
            to="/login"
            className="text-sm text-muted-foreground underline"
          >
            Go to sign in
          </Link>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <Navigate
        to="/login"
        replace
        state={
          wasSignedIn.current
            ? null
            : { savingsLocation: location }
        }
      />
    );
  }

  if (
    allowedRoles &&
    !allowedRoles.includes(user?.role)
  ) {
    return (
      <Navigate
        to="/dashboard"
        replace
      />
    );
  }

  return children;
}

export default ProtectedRoute;
