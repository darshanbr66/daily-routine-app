import { Button } from "@/components/ui/button";

import { formatRupees } from "../lib/format";

/** One slim line: what the days up to today still need, and additions. */
function OutstandingBar({ summary, onOpen }) {
  const { outstandingAmount, outstandingDays, additionalAmount } = summary;

  return (
    <div className="mt-3 flex items-center justify-between gap-2 text-sm text-slate-600">
      <p>
        Outstanding up to today:{" "}
        <strong
          className={outstandingAmount > 0 ? "text-amber-700" : "text-slate-900"}
        >
          {formatRupees(outstandingAmount)}
        </strong>
        {outstandingDays > 0 &&
          ` (${outstandingDays} ${outstandingDays === 1 ? "day" : "days"})`}
        {additionalAmount > 0 && (
          <>
            {" "}
            · Additional amounts:{" "}
            <strong className="text-slate-900">
              {formatRupees(additionalAmount)}
            </strong>
          </>
        )}
      </p>
      {outstandingDays > 0 && (
        <Button
          variant="outline"
          size="sm"
          aria-label="View outstanding days"
          onClick={onOpen}
        >
          View
        </Button>
      )}
    </div>
  );
}

export default OutstandingBar;
