import { useSelector } from "react-redux";

import { useUpdateUserRole, useUpdateUserStatus } from "../hooks/useUserActions";
import ConfirmAction from "./ConfirmAction";

function UserActions({ user }) {
  const me = useSelector((state) => state.auth.user);
  const status = useUpdateUserStatus(user._id);
  const role = useUpdateUserRole(user._id);
  const name = user.firstName || user.email;

  if (me?._id === user._id) {
    return (
      <p className="text-sm text-slate-500">
        This is your own account. Another administrator can change its role or
        status.
      </p>
    );
  }

  const setStatus = (value) => (reason) =>
    status.mutateAsync({ status: value, reason });

  return (
    <div className="flex flex-wrap gap-2">
      {user.status !== "active" && (
        <ConfirmAction
          label={user.status === "blocked" ? "Unblock" : "Activate"}
          title={`Let ${name} sign in again?`}
          description="They can use their account again, with everything in it."
          onConfirm={setStatus("active")}
        />
      )}
      {user.role === "admin" ? (
        <ConfirmAction
          label="Remove administrator"
          title={`Remove ${name} as an administrator?`}
          description="They keep their account but lose the Admin Portal at once, and have to sign in again."
          onConfirm={() => role.mutateAsync("user")}
        />
      ) : (
        <ConfirmAction
          label="Make administrator"
          title={`Make ${name} an administrator?`}
          description="They will be able to see all users, block accounts and send announcements. They have to sign in again."
          onConfirm={() => role.mutateAsync("admin")}
        />
      )}
      {user.status !== "inactive" && (
        <ConfirmAction
          label="Deactivate"
          title={`Deactivate ${name}?`}
          description="They are signed out at once and can't sign in until you activate the account. Nothing is deleted."
          destructive
          askReason
          onConfirm={setStatus("inactive")}
        />
      )}
      {user.status !== "blocked" && (
        <ConfirmAction
          label="Block"
          title={`Block ${name}?`}
          description="They are signed out at once and can't sign in until you unblock them. Nothing is deleted."
          destructive
          askReason
          onConfirm={setStatus("blocked")}
        />
      )}
    </div>
  );
}

export default UserActions;
