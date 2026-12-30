import { useMoney } from "../hooks/useCurrency";


/** The year's totals and progress bar, on one line in the header. */
function SavingsSummary({ summary }) {
  const money = useMoney();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 @min-[52rem]:flex-nowrap @min-[72rem]:text-sm">
      <p className="@min-[52rem]:whitespace-nowrap">
        <strong className="text-slate-900">
          {money(summary.savedAmount)}
        </strong>{" "}
        saved ·{" "}
        <strong className="text-slate-900">
          {money(summary.remainingAmount)}
        </strong>{" "}
        left · {summary.savedDays}/{summary.totalDays} days ·{" "}
        {summary.percentage}%
      </p>

      <div
        role="progressbar"
        aria-label="Challenge completed"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={summary.percentage}
        className="h-2 min-w-12 flex-1 overflow-hidden rounded-full bg-slate-200"
      >
        <div
          className="h-full rounded-full bg-indigo-600 transition-[width]"
          style={{ width: `${summary.percentage}%` }}
        />
      </div>
    </div>
  );
}

export default SavingsSummary;
