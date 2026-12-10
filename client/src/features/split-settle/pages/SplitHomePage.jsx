import { Link } from "react-router-dom";
import { FaArrowDown, FaArrowUp, FaCheck, FaChevronRight, FaCog, FaWallet } from "react-icons/fa";

import PageHeader from "@/components/common/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";

import NotificationsSheet from "../components/NotificationsSheet";
import { useSplitHome } from "../hooks/useSplitOverview";
import { errorMessage } from "../lib/errors";
import { formatMoney } from "../lib/money";
import { checkingText, heroText, personRow } from "../lib/overviewView";

const TONE = { owed: "bg-emerald-50 border-emerald-200 text-emerald-800", owe: "bg-amber-50 border-amber-200 text-amber-900", settled: "bg-white border-slate-200 text-slate-700", verifying: "bg-white border-slate-200 text-slate-500" };
const ICON = { owed: FaArrowDown, owe: FaArrowUp, settled: FaCheck };

/**
 * Module home (UI/UX §3.1; Phase 7.2): overall position from verified
 * balances only (ADR-026), people you owe / who owe you, this month's
 * share, pending confirmations. Groups being checked are named, not added.
 */
function SplitHomePage() {
  const { data, isLoading, isError, error, refetch } = useSplitHome();
  const hero = heroText(data);
  const Icon = ICON[hero.tone];
  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      <PageHeader
        title="Split & Settle"
        description="Who owes whom, across all your groups."
        icon={FaWallet}
        action={
          <div className="flex items-center gap-2">
            <NotificationsSheet />
            <Link to="/dashboard/split/settings" aria-label="Split & Settle settings" className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50">
              <FaCog aria-hidden="true" />
            </Link>
          </div>
        }
      />
      {isLoading && <Skeleton className="h-32 w-full rounded-2xl" />}
      {isError && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {errorMessage(error, "Couldn't load your balances.")}{" "}
          <button type="button" className="font-semibold underline" onClick={() => refetch()}>
            Try again
          </button>
        </div>
      )}
      {data && (
        <>
          <section className={`rounded-2xl border p-5 ${TONE[hero.tone]}`} aria-live="polite">
            <p className="flex items-center gap-2 text-2xl font-bold tabular-nums">
              {Icon && <Icon className="h-5 w-5" aria-hidden="true" />}
              {hero.title}
            </p>
            {hero.detail && <p className="mt-1 text-sm tabular-nums">{hero.detail}</p>}
            {checkingText(data.groupsBeingChecked) && <p className="mt-2 text-xs italic">{checkingText(data.groupsBeingChecked)}</p>}
          </section>

          <div className="grid gap-3 sm:grid-cols-2">
            <Link to="/dashboard/split/insights" className="flex min-h-14 items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 text-sm">
              <span>
                This month <span className="font-semibold tabular-nums">{formatMoney(data.thisMonthMyShareMinor, data.currency)}</span> your share
              </span>
              <FaChevronRight className="h-3 w-3 text-slate-400" aria-hidden="true" />
            </Link>
            <Link to="/dashboard/split/groups" className="flex min-h-14 items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 text-sm">
              <span>
                {data.pendingConfirmations > 0 ? `${data.pendingConfirmations} waiting for you to confirm` : `${data.groupCount} ${data.groupCount === 1 ? "group" : "groups"}`}
              </span>
              <FaChevronRight className="h-3 w-3 text-slate-400" aria-hidden="true" />
            </Link>
          </div>

          <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-labelledby="split-people-heading">
            <h2 id="split-people-heading" className="font-semibold text-slate-900">
              People
            </h2>
            {data.people.length === 0 ? (
              <p className="mt-2 text-sm text-slate-500">{data.groupCount === 0 ? "Create a group or add a personal expense to get started." : "Nobody owes anybody right now."}</p>
            ) : (
              <ul className="mt-2 divide-y divide-slate-100">
                {data.people.map((p) => {
                  const row = personRow(p, data.currency);
                  return (
                    <li key={row.key}>
                      <Link to={`/dashboard/split/people/${encodeURIComponent(row.key)}`} className="flex min-h-14 items-center gap-3 py-2 hover:bg-slate-50">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-slate-900">
                            {row.name}
                            {row.placeholder && <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-normal text-slate-600">not on Daily Routine</span>}
                          </span>
                          <span className="block truncate text-xs text-slate-500">{row.groupsText}</span>
                        </span>
                        <span className={`shrink-0 text-sm font-semibold tabular-nums ${row.tone === "owed" ? "text-emerald-700" : "text-amber-700"}`}>{row.text}</span>
                        <FaChevronRight className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <div className="flex flex-wrap gap-2">
            <Link to="/dashboard/split/personal" className="inline-flex min-h-11 items-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium">
              Personal expenses
            </Link>
            <Link to="/dashboard/split/groups" className="inline-flex min-h-11 items-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium">
              All groups
            </Link>
          </div>
        </>
      )}
    </div>
  );
}

export default SplitHomePage;
