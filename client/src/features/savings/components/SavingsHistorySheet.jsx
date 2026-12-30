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

import { useReverseAdditional } from "../hooks/useAdditional";
import { useMoney } from "../hooks/useCurrency";
import { useSavingsHistory } from "../hooks/useSavings";
import { formatChartDate, formatIst } from "../lib/format";
import { describeEvent } from "../lib/transactions";
import HistoryList from "./HistoryList";
import ReverseButton from "./ReverseButton";

const ACTIONS = [
  { value: "", label: "All" },
  { value: "saved", label: "Saved" },
  { value: "unsaved", label: "Unsaved" },
  { value: "additional", label: "Additional" },
];

/** One year's audit history. Read-only: records are never removed. */
function SavingsHistorySheet({ year, entries, open, onOpenChange }) {
  const money = useMoney();
  const [action, setAction] = useState("");
  const [date, setDate] = useState("");

  const day = entries.find((entry) => entry.date === date)?.day ?? null;
  const query = useSavingsHistory(year, { action, day }, open);
  const reverse = useReverseAdditional();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Savings history {year}</SheetTitle>
          <SheetDescription>
            Every change, newest first, in Indian Standard Time. Transfers
            between Extra Savings and days are listed under Extra Savings.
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
              Challenge date
            </label>
            <Input
              id="savings-history-date"
              type="date"
              min={entries[0].date}
              max={entries.at(-1).date}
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
            <p className="text-slate-500">Choose a date from {formatChartDate(entries[0].date)} to{" "}
              {formatChartDate(entries.at(-1).date)}.</p>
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
                  <div className="flex items-start justify-between gap-2">
                    <p>
                      <strong>
                        {describeEvent(item)} {money(item.amount)}
                      </strong>
                      {item.reversed && (
                        <span className="text-slate-500"> (reversed)</span>
                      )}
                    </p>
                    {item.action === "additional" && !item.reversed && (
                      <ReverseButton
                        id={item.id}
                        label={`Additional ${money(item.amount)} for ${formatChartDate(item.date)}`}
                        reverse={reverse}
                      />
                    )}
                  </div>
                  {item.extraAmount > 0 && (
                    <p className="text-xs text-slate-600">
                      {money(item.extraAmount)}{" "}
                      {item.action === "saved"
                        ? "came from Extra Savings"
                        : "returned to Extra Savings"}
                    </p>
                  )}
                  <dl className="grid grid-cols-[auto_1fr] gap-x-2 text-xs text-slate-500">
                    <dt>Challenge date</dt>
                    <dd>{formatChartDate(item.date)}</dd>
                    <dt>Transaction date</dt>
                    <dd>{formatIst(item.at)}</dd>
                  </dl>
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
