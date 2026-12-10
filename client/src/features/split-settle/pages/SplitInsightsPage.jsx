import { useState } from "react";
import { FaChartPie } from "react-icons/fa";
import dayjs from "dayjs";

import PageHeader from "@/components/common/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";

import { useSpending } from "../hooks/useSplitOverview";
import { categoryOf } from "../lib/expenseForm";
import { errorMessage } from "../lib/errors";
import { formatMoney } from "../lib/money";
import { bucketBars, checkingText, monthBounds } from "../lib/overviewView";

const RANGES = [
  { id: "month", label: "This month" },
  { id: "last", label: "Last month" },
  { id: "quarter", label: "Last 3 months" },
];
const rangeOf = (id) => {
  const now = dayjs();
  if (id === "last") return { from: now.subtract(1, "month").startOf("month").format("YYYY-MM-DD"), to: now.subtract(1, "month").endOf("month").format("YYYY-MM-DD") };
  if (id === "quarter") return { from: now.subtract(2, "month").startOf("month").format("YYYY-MM-DD"), to: now.format("YYYY-MM-DD") };
  return monthBounds();
};

/**
 * Insights (Phase 7.4; financial rules §13): "my share" = my share of group
 * expenses + my personal expenses, by expense date. Settlements are not
 * spending. The chart is decorative; the list below it carries the same
 * figures for screen readers. Totals equal the listed items (FR-7.3).
 */
function SplitInsightsPage() {
  const [range, setRange] = useState("month");
  const [groupBy, setGroupBy] = useState("category");
  const [scope, setScope] = useState("all");
  const params = { ...rangeOf(range), groupBy, scope };
  const { data, isLoading, isError, error } = useSpending(params);
  const label = (b) => (groupBy === "category" ? `${categoryOf(b.key).icon} ${categoryOf(b.key).label}` : groupBy === "month" ? dayjs(`${b.key}-01`).format("MMM YYYY") : b.label);
  const bars = data ? bucketBars(data.buckets) : [];
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <PageHeader title="Insights" description="Your share of spending: group expenses plus personal ones." icon={FaChartPie} />
      <div className="flex flex-wrap gap-2">
        <Segmented options={RANGES} value={range} onChange={setRange} label="Period" />
        <Segmented options={[{ id: "category", label: "Category" }, { id: "month", label: "Month" }, { id: "group", label: "Group" }]} value={groupBy} onChange={setGroupBy} label="Group by" />
        <Segmented options={[{ id: "all", label: "All" }, { id: "group", label: "Groups" }, { id: "personal", label: "Personal" }]} value={scope} onChange={setScope} label="Include" />
      </div>
      {isLoading && <Skeleton className="h-48 w-full rounded-2xl" />}
      {isError && <p className="text-sm text-slate-700">{errorMessage(error)}</p>}
      {data && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-labelledby="split-insights-total">
          <h2 id="split-insights-total" className="text-sm text-slate-600">
            Your share, {dayjs(data.from).format("D MMM")} – {dayjs(data.to).format("D MMM YYYY")}
          </h2>
          <p className="text-3xl font-bold tabular-nums text-slate-900">{formatMoney(data.totalMinor, data.currency)}</p>
          {checkingText(data.groupsBeingChecked) && <p className="text-xs italic text-slate-500">{checkingText(data.groupsBeingChecked)}</p>}
          {bars.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">Nothing in this period.</p>
          ) : (
            <>
              <svg className="mt-4 w-full" viewBox={`0 0 1000 ${bars.length * 36}`} role="img" aria-hidden="true" preserveAspectRatio="none">
                {bars.map((b, i) => (
                  <rect key={b.key} x="0" y={i * 36 + 8} width={Math.max(b.permille, 4)} height="20" rx="6" className="fill-indigo-500" />
                ))}
              </svg>
              <table className="mt-3 w-full text-sm">
                <caption className="sr-only">Spending by {groupBy}</caption>
                <tbody>
                  {bars.map((b) => (
                    <tr key={b.key} className="border-t border-slate-100">
                      <th scope="row" className="py-2 text-left font-normal text-slate-700">
                        {label(b)} <span className="text-xs text-slate-400">({b.count})</span>
                      </th>
                      <td className="py-2 text-right font-semibold tabular-nums">{formatMoney(b.totalMinor, data.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {data.itemCount > 0 && (
            <details className="mt-3">
              <summary className="min-h-11 cursor-pointer text-sm font-medium text-indigo-600">Show the {data.itemCount} expenses behind this total</summary>
              <ul className="divide-y divide-slate-100 text-sm">
                {data.items.map((i) => (
                  <li key={`${i.scope}-${i.id}`} className="flex justify-between gap-3 py-2">
                    <span className="min-w-0 truncate">
                      {i.description} <span className="text-xs text-slate-500">· {i.groupName || "Personal"} · {dayjs(i.expenseDate).format("D MMM")}</span>
                    </span>
                    <span className="shrink-0 tabular-nums">{formatMoney(i.amountMinor, data.currency)}</span>
                  </li>
                ))}
              </ul>
              {data.itemCount > data.items.length && <p className="text-xs text-slate-500">Showing the latest {data.items.length}.</p>}
            </details>
          )}
        </section>
      )}
    </div>
  );
}

function Segmented({ options, value, onChange, label }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-xl bg-slate-100 p-1">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={`min-h-11 rounded-lg px-3 text-sm ${value === o.id ? "bg-white font-semibold text-indigo-700 shadow-sm" : "text-slate-600"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export default SplitInsightsPage;
