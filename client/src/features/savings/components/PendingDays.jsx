import { describePending } from "../lib/pending";

/** Past days that aren't saved, with their dates; nothing if there are none. */
function PendingDays({ data, onOpen }) {
  const pending = describePending(data);
  if (!pending) return null;

  return (
    <div
      aria-live="polite"
      className="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-xs text-slate-700 @min-[72rem]:text-sm"
    >
      <strong className="text-amber-700">{pending.title}</strong>
      <span>{pending.ranges.join(", ")}</span>
      {pending.more > 0 && (
        <button
          type="button"
          onClick={onOpen}
          className="font-medium text-indigo-700 underline underline-offset-2"
        >
          and {pending.more} more
        </button>
      )}
    </div>
  );
}

export default PendingDays;
