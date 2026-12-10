import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { FaCog, FaPlus, FaUsers } from "react-icons/fa";

import PageHeader from "@/components/common/PageHeader";
import LoadingButton from "@/components/common/LoadingButton";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";

import GroupAvatar from "../components/GroupAvatar";
import GroupFormSheet from "../components/GroupFormSheet";
import NotificationsSheet from "../components/NotificationsSheet";
import { useCreateGroup, useGroups } from "../hooks/useSplitGroups";
import { useFinancialGuard } from "../hooks/useSplitFinancials";
import { errorMessage } from "../lib/errors";
import { ROLE_LABELS } from "../lib/permissions";

/** "My groups" (Phase 2: groups and members; expenses arrive in Phase 3). */
function SplitGroupsPage() {
  const navigate = useNavigate();
  const [showFormer, setShowFormer] = useState(false);
  const [creating, setCreating] = useState(false);
  useFinancialGuard();
  const { data: groups, isLoading, isError, error, refetch } = useGroups({ includeFormer: showFormer });
  const create = useCreateGroup({
    onDone: (view) => {
      setCreating(false);
      navigate(`/dashboard/split/groups/${view.id}`);
    },
  });

  const active = (groups || []).filter((g) => g.status === "active" && g.access === "active");
  const archived = (groups || []).filter((g) => g.status === "archived" && g.access === "active");
  const former = (groups || []).filter((g) => g.access === "former");

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 pb-24">
      <PageHeader
        title="Split & Settle"
        description="Share costs with your flatmates, trips and friends."
        icon={FaUsers}
        action={
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <NotificationsSheet />
            <Link
              to="/dashboard/split/settings"
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              aria-label="Split & Settle settings"
            >
              <FaCog aria-hidden="true" />
            </Link>
            <LoadingButton className="min-h-11 flex-1 sm:flex-none" onClick={() => setCreating(true)}>
              <FaPlus aria-hidden="true" /> New group
            </LoadingButton>
          </div>
        }
      />

      {isLoading && (
        <div className="space-y-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20 w-full rounded-2xl" />
          ))}
        </div>
      )}

      {isError && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p>{errorMessage(error, "Couldn't load your groups.")}</p>
          <button type="button" className="mt-2 font-semibold underline" onClick={() => refetch()}>
            Try again
          </button>
        </div>
      )}

      {!isLoading && !isError && active.length === 0 && archived.length === 0 && former.length === 0 && (
        <div className="flex flex-col items-center rounded-2xl border border-dashed bg-white px-6 py-14 text-center">
          <div className="mb-4 text-4xl" aria-hidden="true">
            👥
          </div>
          <h2 className="text-xl font-bold text-slate-900">No groups yet</h2>
          <p className="mt-2 max-w-sm text-sm text-slate-500">
            Create a group for your flat, a trip or anything you share, then add the people in it.
          </p>
          <LoadingButton className="mt-6 min-h-11" onClick={() => setCreating(true)}>
            Create your first group
          </LoadingButton>
        </div>
      )}

      <GroupSection title={null} groups={active} />
      <GroupSection title="Archived" groups={archived} />
      {showFormer && <GroupSection title="Groups you've left" groups={former} />}

      {!isLoading && (
        <button
          type="button"
          className="min-h-11 text-sm font-medium text-indigo-600 hover:underline"
          onClick={() => setShowFormer((v) => !v)}
        >
          {showFormer ? "Hide groups you've left" : "Show groups you've left"}
        </button>
      )}

      <GroupFormSheet
        open={creating}
        onOpenChange={setCreating}
        pending={create.isPending}
        onSubmit={({ body, idempotencyKey }) => create.mutate({ body, idempotencyKey })}
      />
    </div>
  );
}

function GroupSection({ title, groups }) {
  if (groups.length === 0) return null;
  return (
    <section className="space-y-3">
      {title && <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h2>}
      <ul className="space-y-3">
        {groups.map((group) => (
          <li key={group.id}>
            <Link
              to={`/dashboard/split/groups/${group.id}`}
              className="flex items-center gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-indigo-300 hover:shadow"
            >
              <GroupAvatar group={group} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-slate-900">{group.name}</p>
                <p className="mt-0.5 text-sm text-slate-500">
                  {group.memberCount} {group.memberCount === 1 ? "member" : "members"}
                  {group.myRole === "admin" ? ` · ${ROLE_LABELS.admin}` : "" /* no "Owner" label: neutral member presentation */}
                </p>
              </div>
              {group.financialLock && group.financialLock.locked && <Badge variant="outline">Paused</Badge>}
              {group.access === "former" && <Badge variant="outline">Read-only</Badge>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default SplitGroupsPage;
