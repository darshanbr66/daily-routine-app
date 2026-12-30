/**
 * A day's checkbox. It is a real checkbox without the browser's drawing,
 * so keyboards and screen readers work as usual, with the mark on top: a
 * check when saved, a dash when partly funded from Extra Savings.
 */
function DayCheckbox({ day, checked, partial, onToggle }) {
  const colours = checked
    ? "border-green-700 bg-green-700"
    : partial
      ? "border-amber-600 bg-amber-600"
      : "border-slate-400 bg-white";

  return (
    <span className="relative size-4 shrink-0">
      <input
        id={`savings-day-${day}`}
        type="checkbox"
        ref={(element) => {
          if (element) element.indeterminate = partial;
        }}
        checked={checked}
        onChange={(event) => {
          // The browser clears the dash on a click; a No must leave it
          event.target.indeterminate = partial;
          onToggle(day);
        }}
        className={`block size-4 cursor-pointer appearance-none rounded border transition-colors outline-none scroll-mt-56 scroll-mb-8 ${colours}`}
      />
      {(checked || partial) && (
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="pointer-events-none absolute inset-0 size-4 text-white"
        >
          <path d={checked ? "M4 8.5 6.75 11.25 12 5.5" : "M4.5 8h7"} />
        </svg>
      )}
    </span>
  );
}

export default DayCheckbox;
