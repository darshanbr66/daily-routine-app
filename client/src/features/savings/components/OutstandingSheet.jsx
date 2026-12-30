import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

import { useMoney } from "../hooks/useCurrency";
import { formatChartDate } from "../lib/format";
import { outstandingDays } from "../lib/yearState";
import DayFigures from "./DayFigures";

/** Every day up to today that isn't fully funded, oldest first. */
function OutstandingSheet({ data, onUseExtra, open, onOpenChange }) {
  const money = useMoney();
  const days = outstandingDays(data);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>
            Outstanding: {money(data.summary.outstandingAmount)}
          </SheetTitle>
          <SheetDescription>
            What the days up to today still need. It is never added to another
            day&apos;s target.
          </SheetDescription>
        </SheetHeader>

        <div className="px-4 pb-6">
          {days.length === 0 && (
            <p className="text-slate-500">Nothing is outstanding.</p>
          )}
          <ul className="divide-y divide-gray-200">
            {days.map((entry) => (
              <li key={entry.day} className="space-y-1.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <p>
                    <strong>{formatChartDate(entry.date)}</strong> · Day{" "}
                    {entry.day}
                  </p>
                  <Button
                    variant="outline"
                    size="xs"
                    aria-label={`Use Extra Savings for ${formatChartDate(entry.date)}`}
                    onClick={() => onUseExtra(entry.day)}
                  >
                    Use Extra Savings
                  </Button>
                </div>
                <DayFigures entry={entry} />
              </li>
            ))}
          </ul>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default OutstandingSheet;
