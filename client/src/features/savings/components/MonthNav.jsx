import { useMemo, useState } from "react";

import { useMoney } from "../hooks/useCurrency";
import { buildMonths, currentMonth, describeMonth } from "../lib/months";

/** Months that jump to their first day, and what the chosen month has saved. */
function MonthNav({ entries, today, headerRef }) {
  const months = useMemo(() => buildMonths(entries), [entries]);
  const money = useMoney();
  // A key, not an index: months can appear. Null: the current month
  const [selected, setSelected] = useState(null);
  const month =
    months.find(({ key }) => key === selected) ??
    months[currentMonth(months, today)];

  const goToMonth = ({ key, firstDay }) => {
    setSelected(key);
    // A month outside the challenge has money but no days
    if (!firstDay) return;

    const checkbox = document.getElementById(`savings-day-${firstDay}`);
    const cellTop = checkbox.closest("label").getBoundingClientRect().top;
    // Where the sticky header ends once the page has scrolled
    const header = headerRef.current;
    const headerBottom =
      parseFloat(getComputedStyle(header).top) + header.offsetHeight;
    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    checkbox.focus({ preventScroll: true });
    window.scrollTo({
      top: window.scrollY + cellTop - headerBottom - 8,
      behavior: reducedMotion ? "auto" : "smooth",
    });
  };

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
      <div
        role="group"
        aria-label="Go to month"
        className="grid w-full grid-cols-6 gap-0.5 sm:auto-cols-fr sm:grid-flow-col sm:grid-cols-none lg:flex lg:w-auto"
      >
        {months.map((item) => (
          <button
            key={item.key}
            type="button"
            aria-label={item.name}
            aria-pressed={item === month}
            onClick={() => goToMonth(item)}
            className={`rounded-md px-1 py-1 font-medium outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-indigo-600 lg:px-2 ${
              item === month
                ? "bg-indigo-100 text-indigo-700"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {item.name.replace(/^(\w{3})\w*/, (_, short) => short)}
          </button>
        ))}
      </div>

      <p aria-live="polite" className="font-medium text-slate-900">
        {describeMonth(month, money)}
      </p>
    </div>
  );
}

export default MonthNav;
