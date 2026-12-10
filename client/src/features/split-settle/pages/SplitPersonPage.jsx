import { Link, useParams } from "react-router-dom";

import { Skeleton } from "@/components/ui/skeleton";

import { usePersonBalance } from "../hooks/useSplitOverview";
import { errorMessage } from "../lib/errors";
import { formatMoney } from "../lib/money";
import { checkingText, personRow } from "../lib/overviewView";

/** Overall balance with one person, per shared group (ADR-026; UI/UX §2 /people/:id). */
function SplitPersonPage() {
  const { key } = useParams();
  const { data, isLoading, isError, error } = usePersonBalance(key);
  const person = data && data.person;
  const row = person ? personRow(person, data.currency) : null;
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link to="/dashboard/split" className="inline-flex min-h-11 items-center text-sm font-medium text-slate-600 hover:text-indigo-600">
        ← Split & Settle
      </Link>
      {isLoading && <Skeleton className="h-32 w-full rounded-2xl" />}
      {isError && <p className="text-sm text-slate-700">{errorMessage(error)}</p>}
      {data && !person && <p className="rounded-2xl border border-slate-200 bg-white p-4 text-slate-700">You're settled up with this person{checkingText(data.groupsBeingChecked) ? ` (${checkingText(data.groupsBeingChecked)})` : ""}.</p>}
      {row && (
        <>
          <section className="rounded-2xl border border-slate-200 bg-white p-4">
            <h1 className="text-xl font-semibold text-slate-900">{row.name}</h1>
            <p className={`mt-1 text-2xl font-bold tabular-nums ${row.tone === "owed" ? "text-emerald-700" : "text-amber-700"}`}>{row.text[0].toUpperCase() + row.text.slice(1)}</p>
            {checkingText(data.groupsBeingChecked) && <p className="mt-1 text-xs italic text-slate-500">{checkingText(data.groupsBeingChecked)}</p>}
          </section>
          <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-labelledby="split-person-groups">
            <h2 id="split-person-groups" className="font-semibold text-slate-900">
              By group
            </h2>
            <ul className="mt-2 divide-y divide-slate-100">
              {person.groups.map((g) => (
                <li key={g.groupId}>
                  <Link to={`/dashboard/split/groups/${g.groupId}?tab=balances`} className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm hover:bg-slate-50">
                    <span className="truncate">{g.type === "direct" ? "Just the two of you" : g.groupName}</span>
                    <span className={`shrink-0 font-semibold tabular-nums ${g.netMinor > 0 ? "text-emerald-700" : "text-amber-700"}`}>
                      {g.netMinor > 0 ? `owes you ${formatMoney(g.netMinor, data.currency)}` : `you owe ${formatMoney(-g.netMinor, data.currency)}`}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-slate-500">Settle up inside each group. Settling across groups at once isn't available yet.</p>
          </section>
        </>
      )}
    </div>
  );
}

export default SplitPersonPage;
