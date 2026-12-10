import { Link } from "react-router-dom";
import { FaStream } from "react-icons/fa";

import PageHeader from "@/components/common/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";

import NotificationsSheet from "../components/NotificationsSheet";
import { useMyActivity } from "../hooks/useSplitAccount";
import { activityRow } from "../lib/activityView";
import { errorMessage } from "../lib/errors";

/** Cross-group activity (Phase 6.2 / UI/UX §2 /activity): what you did and what involved you. */
function SplitActivityPage() {
  const query = useMyActivity();
  const items = ((query.data && query.data.pages) || []).flatMap((p) => p.items || []).map((i) => ({ ...activityRow(i), groupId: i.groupId }));
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <PageHeader title="Activity" description="What you did, and what involved you, across your groups." icon={FaStream} action={<NotificationsSheet />} />
      {query.isLoading && <Skeleton className="h-48 w-full rounded-2xl" />}
      {query.isError && <p className="text-sm text-slate-700">{errorMessage(query.error)}</p>}
      {!query.isLoading && items.length === 0 && <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-500">Nothing yet.</p>}
      {items.length > 0 && (
        <ol className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
          {items.map((row) => (
            <li key={row.key}>
              <Link to={`/dashboard/split/groups/${row.groupId}?tab=activity`} className="block min-h-12 px-4 py-2 text-sm hover:bg-slate-50">
                <p className="text-slate-800">
                  {row.text}
                  {row.amount && <span className="ml-1 font-semibold tabular-nums">· {row.amount}</span>}
                </p>
                <p className="text-xs text-slate-500">
                  {row.group} · {row.when}
                  {row.diff && <span className="ml-2 tabular-nums">{row.diff}</span>}
                </p>
              </Link>
            </li>
          ))}
        </ol>
      )}
      {query.hasNextPage && (
        <button type="button" className="min-h-11 text-sm font-medium text-indigo-600" onClick={() => query.fetchNextPage()}>
          Show older
        </button>
      )}
    </div>
  );
}

export default SplitActivityPage;
