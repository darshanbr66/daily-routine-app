import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

import { useAddAdditional, useReverseAdditional } from "../hooks/useAdditional";
import { useMoney } from "../hooks/useCurrency";
import { useSavingsDay } from "../hooks/useSavings";
import { formatChartDate, formatIst } from "../lib/format";
import { MAX_AMOUNT } from "../lib/limits";
import { createRequestKeys } from "../lib/requestKey";
import { describeDayTransaction } from "../lib/transactions";
import AmountInput from "./AmountInput";
import ReverseButton from "./ReverseButton";

/** Every amount saved for the day on its own line, then the total. */
function DayTransactions({ year, day }) {
  const money = useMoney();
  const { data, isError } = useSavingsDay(year, day);
  const reverse = useReverseAdditional();

  if (!data) {
    return (
      <p className="text-sm text-slate-500">
        {isError ? "Couldn't load the transactions." : "Loading..."}
      </p>
    );
  }

  return (
    <div className="text-sm">
      <ul className="divide-y divide-gray-200">
        {data.transactions.map((item) => (
          <li
            key={item.id}
            className="flex items-start justify-between gap-2 py-1.5"
          >
            <div>
              <p>
                <strong>{money(item.amount)}</strong>{" "}
                {describeDayTransaction(item)}
              </p>
              {item.at && (
                <p className="text-xs text-slate-500">{formatIst(item.at)}</p>
              )}
            </div>
            {item.type === "additional" && (
              <ReverseButton
                id={item.id}
                label={`${describeDayTransaction(item)}, ${money(item.amount)}`}
                reverse={reverse}
              />
            )}
          </li>
        ))}
      </ul>
      <p className="flex justify-between border-t border-gray-300 pt-1.5 font-semibold">
        <span>Total for this date</span>
        <span>{money(data.totalAmount)}</span>
      </p>
    </div>
  );
}

function AdditionalForm({ year, entries, isAdding, onAdd }) {
  const [day, setDay] = useState("");
  const [amount, setAmount] = useState("");

  const savedDays = entries.filter((entry) => entry.saved);
  const selected = savedDays.find((entry) => entry.day === Number(day));

  const submit = (event) => {
    event.preventDefault();
    if (isAdding) return;
    onAdd({ year, day: selected.day, amount: Number(amount) }, () =>
      setAmount("")
    );
  };

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className="space-y-2">
        <label htmlFor="additional-day" className="font-semibold">
          Saved day
        </label>
        <select
          id="additional-day"
          required
          disabled={isAdding}
          value={selected ? day : ""}
          onChange={(event) => setDay(event.target.value)}
          className="h-8 w-full rounded-lg border border-input bg-white px-2"
        >
          <option value="">Choose a saved day</option>
          {savedDays.map((entry) => (
            <option key={entry.day} value={entry.day}>
              {formatChartDate(entry.date)} · Day {entry.day}
            </option>
          ))}
        </select>
        <div className="flex gap-2">
          <AmountInput
            aria-label="Amount to add"
            max={MAX_AMOUNT}
            disabled={isAdding}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
          <Button type="submit" disabled={isAdding}>
            {isAdding ? "Adding..." : "Add amount"}
          </Button>
        </div>
      </form>

      {selected && <DayTransactions year={year} day={selected.day} />}
    </div>
  );
}

/**
 * More money for a day that is already saved. Separate from the chart's
 * checkboxes, which only save and unsave days.
 *
 * Stays mounted, and can't be closed while an amount is being sent: a
 * retry after an error, even after reopening, keeps its request key, and
 * a finished request always gives it up.
 */
function AdditionalSheet({ year, entries, open, onOpenChange }) {
  const [keys] = useState(createRequestKeys);
  const add = useAddAdditional();

  const addAmount = (details, onAdded) =>
    add.mutate(
      { ...details, requestKey: keys.keyFor(details) },
      {
        onSuccess: () => {
          keys.done();
          onAdded();
        },
      }
    );

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (next || !add.isPending) onOpenChange(next);
      }}
    >
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Add another amount</SheetTitle>
          <SheetDescription>
            For a day that is already saved. It is recorded as a separate
            transaction, and the day&apos;s target stays the same.
          </SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6">
          <AdditionalForm
            year={year}
            entries={entries}
            isAdding={add.isPending}
            onAdd={addAmount}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default AdditionalSheet;
