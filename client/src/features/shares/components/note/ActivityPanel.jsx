import { ArrowRight, History, Loader2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { useShareActivity } from "../../hooks/useNoteHistory";

import PersonAvatar from "./PersonAvatar";
import {
  dateTimeLabel,
  describeActivity,
  groupByDay,
  timeLabel,
} from "./activityFormat";

function ChangeValues({ change }) {
  if (!change) return null;

  if (change.kind === "color") {
    return (
      <div className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500">
        <span
          className="h-4 w-4 rounded border border-slate-300"
          style={{ backgroundColor: change.from }}
          title={change.from}
        />
        <ArrowRight className="h-3 w-3" />
        <span
          className="h-4 w-4 rounded border border-slate-300"
          style={{ backgroundColor: change.to }}
          title={change.to}
        />
      </div>
    );
  }

  if (change.kind === "chip") {
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-slate-500 line-through decoration-slate-400">
          {change.from}
        </span>
        <ArrowRight className="h-3 w-3 text-slate-400" />
        <span className="rounded-md bg-indigo-50 px-1.5 py-0.5 font-medium text-indigo-700">
          {change.to}
        </span>
      </div>
    );
  }

  return (
    <div className="mt-1.5 space-y-0.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs">
      <p className="break-words text-slate-500 line-through decoration-slate-400">
        {change.from}
      </p>
      <p className="break-words font-medium text-slate-800">{change.to}</p>
    </div>
  );
}

function ActivityItem({ item, onViewChanges }) {
  const { text, change, detail, revisions } = describeActivity(item);
  const canCompare =
    revisions &&
    Number.isInteger(revisions.from) &&
    Number.isInteger(revisions.to);

  return (
    <li className="relative flex gap-3 pb-5 last:pb-0">
      {/* timeline rail */}
      <span
        aria-hidden
        className="absolute left-4 top-9 bottom-0 w-px bg-slate-200 [li:last-child>&]:hidden"
      />

      <PersonAvatar
        name={item.actor.name}
        avatar={item.actor.avatar}
        size="sm"
        className="relative"
      />

      <div className="min-w-0 flex-1 pt-0.5">
        <p className="text-sm leading-snug text-slate-600">
          <span className="font-semibold text-slate-900">
            {item.actor.isYou ? "You" : item.actor.name}
          </span>{" "}
          <span className="break-words">{text}</span>
        </p>

        <p
          className="mt-0.5 text-xs text-slate-400"
          title={dateTimeLabel(item.createdAt)}
        >
          {timeLabel(item.createdAt)}
          {detail && <span> · {detail}</span>}
        </p>

        <ChangeValues change={change} />

        {canCompare && (
          <button
            type="button"
            onClick={() => onViewChanges(revisions)}
            className="mt-1.5 inline-flex items-center gap-1 rounded-md text-xs font-medium text-indigo-600 hover:text-indigo-700 hover:underline"
          >
            View changes
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * Who changed what, newest first, grouped by day.
 * Owner and editors only (the server refuses everyone else).
 */
function ActivityPanel({ token, onViewChanges, className }) {
  const {
    data,
    error,
    isLoading,
    isFetching,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    refetch,
  } = useShareActivity(token, true);

  const items = data?.pages.flatMap((p) => p.items) ?? [];
  const groups = groupByDay(items);

  return (
    <section
      className={cn(
        "flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white shadow-sm",
        className
      )}
      aria-labelledby="activity-heading"
    >
      <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <h2
          id="activity-heading"
          className="flex items-center gap-2 text-sm font-semibold text-slate-900"
        >
          <History className="h-4 w-4 text-slate-500" />
          Activity
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title="Refresh"
          aria-label="Refresh activity"
          onClick={() => refetch()}
          disabled={isFetching}
        >
          <RefreshCw className={cn(isFetching && "animate-spin")} />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 lg:max-h-[calc(100dvh-14rem)]">
        {isLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-slate-400" />
          </div>
        ) : error ? (
          <p className="py-6 text-center text-sm text-slate-500">
            {error.response?.data?.message || "Couldn't load activity."}
          </p>
        ) : !items.length ? (
          <p className="py-6 text-center text-sm text-slate-500">
            No activity yet.
          </p>
        ) : (
          <div className="space-y-5">
            {groups.map((group) => (
              <div key={group.label}>
                <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  {group.label}
                </h3>
                <ol>
                  {group.items.map((item) => (
                    <ActivityItem
                      key={item.id}
                      item={item}
                      onViewChanges={onViewChanges}
                    />
                  ))}
                </ol>
              </div>
            ))}

            {hasNextPage && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full"
                disabled={isFetchingNextPage}
                onClick={() => fetchNextPage()}
              >
                {isFetchingNextPage && (
                  <Loader2 className="h-4 w-4 animate-spin" />
                )}
                Load older activity
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export default ActivityPanel;
