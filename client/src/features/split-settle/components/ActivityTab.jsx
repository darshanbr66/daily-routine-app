import { Skeleton } from "@/components/ui/skeleton";

import { useGroupActivity } from "../hooks/useSplitAccount";
import { useFinancialsHidden } from "../hooks/useSplitFinancials";
import { errorMessage } from "../lib/errors";
import { activityRow } from "../lib/activityView";

/**
 * Group activity (Phase 6.2): who did what, newest first, with readable
 * changes. Former members see only what involved them (server-side).
 * Amounts only while the group's figures are visible.
 */
function ActivityTab({ group }) {
  const query = useGroupActivity(group.id);
  const hidden = useFinancialsHidden(group.id);
  if (query.isLoading) return <Skeleton className="h-48 w-full rounded-2xl" />;
  if (query.isError) return <p className="text-sm text-slate-700">{errorMessage(query.error, "Couldn't load activity.")}</p>;
  const items = query.data.pages.flatMap((p) => p.items || []).map((i) => activityRow(hidden ? { ...i, financialsHidden: true } : i));
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-labelledby="split-activity-heading">
      <h2 id="split-activity-heading" className="font-semibold text-slate-900">
        Activity
      </h2>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">Nothing yet.</p>
      ) : (
        <ol className="mt-2 divide-y divide-slate-100">
          {items.map((row) => (
            <li key={row.key} className="py-2 text-sm">
              <p className="text-slate-800">
                {row.text}
                {row.amount && <span className="ml-1 font-semibold tabular-nums">· {row.amount}</span>}
              </p>
              <p className="text-xs text-slate-500">
                {row.when}
                {row.diff && <span className="ml-2 tabular-nums">{row.diff}</span>}
              </p>
            </li>
          ))}
        </ol>
      )}
      {query.hasNextPage && (
        <button type="button" className="mt-2 min-h-11 text-sm font-medium text-indigo-600" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
          Show older activity
        </button>
      )}
    </section>
  );
}

export default ActivityTab;
