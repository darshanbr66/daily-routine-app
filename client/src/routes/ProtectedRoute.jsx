import { Navigate } from "react-router-dom";
import { useSelector } from "react-redux";

import LoadingState from "@/components/common/LoadingState";

function ProtectedRoute({
  children,
  allowedRoles,
}) {
  const {
    isAuthenticated,
    initialized,
    user,
  } = useSelector((state) => state.auth);

  if (!initialized) {
    return (
      <LoadingState message="Restoring your session..." />
    );
  }

  if (!isAuthenticated) {
    return (
      <Navigate
        to="/login"
        replace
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