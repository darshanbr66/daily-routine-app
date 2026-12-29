import { memo } from "react";

import { formatChartDate, formatIst, formatRupees } from "../lib/format";

/**
 * One day: checkbox on the left, date above the bold amount. The whole
 * cell is the checkbox's label, so it is one large target. Ticking
 * only changes colours, never sizes, so the chart doesn't move. A day
 * partly funded from Extra Savings shows a dash instead of a tick, and a
 * plus after the amount means more was saved than the target.
 */
function SavingsCell({ entry, isDue, onToggle }) {
  const partial = !entry.saved && entry.extraAmount > 0;
  const extraNote =
    entry.extraAmount > 0
      ? `${formatRupees(entry.extraAmount)} of ${formatRupees(entry.amount)} from Extra Savings`
      : "";
  const savedNote = entry.savedAt ? `Saved ${formatIst(entry.savedAt)}` : "";
  const outstandingNote =
    isDue && !entry.saved
      ? `${formatRupees(entry.outstandingAmount)} outstanding`
      : "";
  const additionalNote =
    entry.additionalAmount > 0
      ? `${formatRupees(entry.additionalAmount)} additional`
      : "";
  const moneyNotes = [extraNote, outstandingNote, additionalNote]
    .filter(Boolean)
    .join(" · ");

  return (
    <label
      title={[savedNote, moneyNotes].filter(Boolean).join(" · ") || undefined}
      className="flex min-w-0 cursor-pointer items-center gap-0.5 border-r border-b border-gray-300 bg-white px-0.5 py-1.5 @min-[77rem]:gap-1 @min-[77rem]:px-1 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-indigo-600"
    >
      <input
        id={`savings-day-${entry.day}`}
        type="checkbox"
        ref={(element) => {
          if (element) element.indeterminate = partial;
        }}
        checked={entry.saved}
        onChange={(event) => {
          // The browser clears the dash on a click; a No must leave it
          event.target.indeterminate = partial;
          onToggle(entry.day);
        }}
        className="h-3 w-3 shrink-0 cursor-pointer accent-green-700 outline-none scroll-mt-56 scroll-mb-8"
      />

      <span className="relative min-w-0 leading-tight tracking-tighter whitespace-nowrap text-gray-900 tabular-nums @min-[88rem]:tracking-normal">
        <span className="block">{formatChartDate(entry.date)}</span>{" "}
        <span
          className={`block font-bold ${
            entry.saved ? "text-green-700" : partial ? "text-amber-700" : ""
          }`}
        >
          {formatRupees(entry.amount)}
          {additionalNote && <span aria-hidden="true">+</span>}
        </span>
        {moneyNotes && <span className="sr-only">{moneyNotes}</span>}
      </span>
    </label>
  );
}

// Only the ticked cell renders again, not all 366
export default memo(SavingsCell);
