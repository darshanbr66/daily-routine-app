import { useMemo, useState } from "react";

import { formatRupees } from "../lib/format";
import { buildMonths, currentMonth } from "../lib/months";

/** Months that jump to their first day, and the chosen month's figures. */
function MonthNav({ year, entries, headerRef }) {
  const [selected, setSelected] = useState(() => currentMonth(year));
  const months = useMemo(() => buildMonths(entries), [entries]);
  const month = months[selected];

  const goToMonth = (index) => {
    setSelected(index);

    const checkbox = document.getElementById(
      `savings-day-${months[index].firstDay}`
    );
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
        className="grid w-full grid-cols-6 gap-0.5 sm:grid-cols-12 lg:flex lg:w-auto"
      >
        {months.map(({ name }, index) => (
          <button
            key={name}
            type="button"
            aria-label={name}
            aria-pressed={index === selected}
            onClick={() => goToMonth(index)}
            className={`rounded-md px-1 py-1 font-medium outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-indigo-600 lg:px-2 ${
              index === selected
                ? "bg-indigo-100 text-indigo-700"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {name.slice(0, 3)}
          </button>
        ))}
      </div>

      <p aria-live="polite">
        {month.name}: {formatRupees(month.saved)} of{" "}
        {formatRupees(month.target)} · {formatRupees(month.remaining)} left
      </p>
    </div>
  );
}

export default MonthNav;
