import { memo } from "react";

import { formatAmount, formatChartDate, formatIst } from "../lib/format";
import DayCheckbox from "./DayCheckbox";

/**
 * One day: checkbox and amount, centred together. The date isn't shown,
 * but is read out, as amounts alone don't say which day it is. The whole
 * cell is the checkbox's label, so it is one large target. Ticking
 * only changes colours, never sizes, so the chart doesn't move. A day
 * partly funded from Extra Savings shows a dash instead of a tick, and a
 * plus after the amount means more was saved than the target.
 */
function SavingsCell({ entry, isDue, onToggle }) {
  const partial = !entry.saved && entry.extraAmount > 0;
  const extraNote =
    entry.extraAmount > 0
      ? `${formatAmount(entry.extraAmount)} of ${formatAmount(entry.amount)} from Extra Savings`
      : "";
  const savedNote = entry.savedAt ? `Saved ${formatIst(entry.savedAt)}` : "";
  const outstandingNote =
    isDue && !entry.saved
      ? `${formatAmount(entry.outstandingAmount)} outstanding`
      : "";
  const additionalNote =
    entry.additionalAmount > 0
      ? `${formatAmount(entry.additionalAmount)} additional`
      : "";
  const moneyNotes = [extraNote, outstandingNote, additionalNote]
    .filter(Boolean)
    .join(" · ");

  return (
    <label
      title={[savedNote, moneyNotes].filter(Boolean).join(" · ") || undefined}
      className={`flex h-10 min-w-0 cursor-pointer items-center justify-center gap-1.5 border-r border-b border-gray-300 px-1 transition-colors has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-indigo-600 ${
        entry.saved ? "bg-green-50" : "bg-white hover:bg-slate-50"
      }`}
    >
      <DayCheckbox
        day={entry.day}
        checked={entry.saved}
        partial={partial}
        onToggle={onToggle}
      />

      <span className="relative leading-none whitespace-nowrap text-gray-900 tabular-nums">
        <span className="sr-only">{formatChartDate(entry.date)} </span>
        <span
          className={`font-semibold ${
            entry.saved ? "text-green-700" : partial ? "text-amber-700" : ""
          }`}
        >
          {formatAmount(entry.amount)}
          {additionalNote && <span aria-hidden="true">+</span>}
        </span>
        {moneyNotes && <span className="sr-only"> {moneyNotes}</span>}
      </span>
    </label>
  );
}

// Only the ticked cell renders again, not all 366
export default memo(SavingsCell);
