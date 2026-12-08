import { Link, useNavigate, useParams } from "react-router-dom";
import { useSelector } from "react-redux";

import LoadingButton from "@/components/common/LoadingButton";
import LoadingState from "@/components/common/LoadingState";

import GroupAvatar from "../components/GroupAvatar";
import { useAcceptInvite, useInvitePreview } from "../hooks/useSplitGroups";
import { errorCode, errorMessage } from "../lib/errors";

/**
 * Invite link landing page: /split/invite/:token (outside the dashboard
 * layout, works signed out). The preview shows only the group name and
 * the inviter's and placeholder's names. Joining requires signing in;
 * the sign-in flow returns to the dashboard, so the page asks the user
 * to open the link again afterwards.
 */
function SplitInvitePage() {
  const { token } = useParams();
  const navigate = useNavigate();
  const { isAuthenticated, initialized } = useSelector((state) => state.auth);
  const { data: invite, isLoading, isError, error } = useInvitePreview(token);
  const accept = useAcceptInvite({ onDone: (view) => navigate(`/dashboard/split/groups/${view.id}`, { replace: true }) });

  let body;
  if (isLoading || !initialized) {
    body = <LoadingState message="Checking your invite..." />;
  } else if (isError) {
    body = (
      <div className="text-center">
        <h1 className="text-xl font-bold text-slate-900">Invite not available</h1>
        <p className="mt-2 text-sm text-slate-600">{errorMessage(error, "This invite link is not valid.")}</p>
        {errorCode(error) === "INVITE_NOT_FOUND" && (
          <p className="mt-2 text-sm text-slate-500">Ask the person who invited you for a new link.</p>
        )}
      </div>
    );
  } else {
    const alreadyMember = errorCode(accept.error) === "ALREADY_MEMBER";
    body = (
      <div className="space-y-5 text-center">
        <div className="flex justify-center">
          <GroupAvatar group={{ icon: invite.groupIcon, color: invite.groupColor, type: "other" }} size="lg" />
        </div>
        <div>
          <p className="text-sm text-slate-500">{invite.inviterName ? `${invite.inviterName} invited you to` : "You're invited to"}</p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">{invite.groupName}</h1>
          <p className="mt-3 text-sm text-slate-600">
            You'll join as <span className="font-semibold">{invite.placeholderName}</span>, with everything already recorded for them.
          </p>
        </div>

        {isAuthenticated ? (
          <LoadingButton className="min-h-11 w-full" loading={accept.isPending} disabled={alreadyMember} onClick={() => accept.mutate(token)}>
            Join group
          </LoadingButton>
        ) : (
          <div className="space-y-3">
            <Link
              to="/login"
              className="flex min-h-11 w-full items-center justify-center rounded-xl bg-indigo-600 px-5 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Sign in to join
            </Link>
            <p className="text-xs text-slate-500">
              After signing in (or creating an account), open this invite link again to join.
            </p>
          </div>
        )}
        {alreadyMember && (
          <p className="text-sm text-slate-600">
            {accept.error.response.data.message}{" "}
            <Link to="/dashboard/split" className="font-medium text-indigo-600 underline">
              Go to your groups
            </Link>
          </p>
        )}
        <p className="text-xs text-slate-400">Not {invite.placeholderName}? Don't use this link.</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b bg-white">
        <div className="mx-auto flex max-w-3xl items-center gap-2 px-4 py-3">
          <img src="/logo-icon.png" alt="" className="h-8 w-8 object-contain" />
          <span className="font-bold text-indigo-600">Daily Routine</span>
        </div>
      </header>
      <main className="mx-auto max-w-md px-4 py-10">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">{body}</div>
      </main>
    </div>
  );
}

export default SplitInvitePage;
