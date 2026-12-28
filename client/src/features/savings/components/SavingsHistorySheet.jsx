import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

import { useSavingsHistory } from "../hooks/useSavings";
import { formatChartDate, formatIst, formatRupees } from "../lib/format";
import HistoryList from "./HistoryList";

const ACTIONS = [
  { value: "", label: "All" },
  { value: "saved", label: "Saved" },
  { value: "unsaved", label: "Unsaved" },
];

/** One year's audit history. Read-only: records are never removed. */
function SavingsHistorySheet({ year, entries, open, onOpenChange }) {
  const [action, setAction] = useState("");
  const [date, setDate] = useState("");

  const day = entries.find((entry) => entry.date === date)?.day ?? null;
  const query = useSavingsHistory(year, { action, day }, open);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Savings history {year}</SheetTitle>
          <SheetDescription>
            Every change, newest first, in Indian Standard Time.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-3 px-4 pb-6">
          <div role="group" aria-label="Show" className="flex gap-1">
            {ACTIONS.map(({ value, label }) => (
              <Button
                key={value}
                size="sm"
                variant={action === value ? "default" : "outline"}
                aria-pressed={action === value}
                onClick={() => setAction(value)}
              >
                {label}
              </Button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="savings-history-date" className="shrink-0">
              Chart date
            </label>
            <Input
              id="savings-history-date"
              type="date"
              min={`${year}-01-01`}
              max={`${year}-12-31`}
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
            {date && (
              <Button variant="ghost" size="sm" onClick={() => setDate("")}>
                Clear
              </Button>
            )}
          </div>

          {date && !day ? (
            <p className="text-slate-500">Choose a date in {year}.</p>
          ) : (
            <HistoryList
              query={query}
              emptyText={
                action || day
                  ? "No changes match these filters."
                  : `No changes yet for ${year}.`
              }
              renderItem={(item) => (
                <>
                  <p>
                    <strong>
                      {item.action === "saved" ? "Saved" : "Unsaved"}{" "}
                      {formatRupees(item.amount)}
                    </strong>{" "}
                    for {formatChartDate(item.date)}
                  </p>
                  {item.extraAmount > 0 && (
                    <p className="text-xs text-slate-600">
                      {formatRupees(item.extraAmount)}{" "}
                      {item.action === "saved"
                        ? "came from Extra Savings"
                        : "returned to Extra Savings"}
                    </p>
                  )}
                  <p className="text-xs text-slate-500">
                    {formatIst(item.at)}
                  </p>
                </>
              )}
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default SavingsHistorySheet;
