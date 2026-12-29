import { useState } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

import { useAddAdditional, useReverseAdditional } from "../hooks/useAdditional";
import { useSavingsDay } from "../hooks/useSavings";
import { formatChartDate, formatIst, formatRupees } from "../lib/format";
import { MAX_RUPEES } from "../lib/limits";
import { createRequestKeys } from "../lib/requestKey";
import { describeDayTransaction } from "../lib/transactions";
import AmountInput from "./AmountInput";
import ReverseButton from "./ReverseButton";

/** Every amount saved for the day on its own line, then the total. */
function DayTransactions({ year, day }) {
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
      <ul className="max-h-48 divide-y divide-gray-200 overflow-y-auto">
        {data.transactions.map((item) => (
          <li
            key={item.id}
            className="flex items-start justify-between gap-2 py-1.5"
          >
            <div>
              <p>
                <strong>{formatRupees(item.amount)}</strong>{" "}
                {describeDayTransaction(item)}
              </p>
              {item.at && (
                <p className="text-xs text-slate-500">{formatIst(item.at)}</p>
              )}
            </div>
            {item.type === "additional" && (
              <ReverseButton
                id={item.id}
                label={`${describeDayTransaction(item)}, ${formatRupees(item.amount)}`}
                reverse={reverse}
              />
            )}
          </li>
        ))}
      </ul>
      <p className="flex justify-between border-t border-gray-300 pt-1.5 font-semibold">
        <span>Total for this date</span>
        <span>{formatRupees(data.totalAmount)}</span>
      </p>
    </div>
  );
}

function AmountForm({ isAdding, onAdd }) {
  const [amount, setAmount] = useState("");

  const submit = (event) => {
    event.preventDefault();
    if (!isAdding) onAdd(Number(amount));
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <AmountInput
        aria-label="Amount to add"
        autoFocus
        max={MAX_RUPEES}
        disabled={isAdding}
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
      />
      <AlertDialogFooter>
        <AlertDialogCancel type="button" disabled={isAdding}>
          Cancel
        </AlertDialogCancel>
        <Button type="submit" disabled={isAdding}>
          {isAdding ? "Adding..." : "Add amount"}
        </Button>
      </AlertDialogFooter>
    </form>
  );
}

/**
 * Opens when a saved day is clicked, so a second click never changes
 * anything by itself. Yes leads to the amount; unsaving is a separate,
 * smaller choice.
 *
 * Stays mounted, and can't be closed while an amount is being sent: a
 * retry after an error, even from a reopened dialog, keeps its request
 * key, and a finished request always gives it up.
 */
function SavedDayDialog({ year, entry, step, onYes, onClose, onUnsave }) {
  const [keys] = useState(createRequestKeys);
  const add = useAddAdditional();

  const addAmount = (amount) => {
    const details = { year, day: entry.day, amount };
    add.mutate(
      { ...details, requestKey: keys.keyFor(details) },
      {
        onSuccess: () => {
          keys.done();
          onClose();
        },
      }
    );
  };

  return (
    <AlertDialog
      open={Boolean(entry)}
      onOpenChange={(open) => {
        if (!open && !add.isPending) onClose();
      }}
    >
      {entry && (
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            // Back to the day that was clicked, for keyboard users
            event.preventDefault();
            document
              .getElementById(`savings-day-${entry.day}`)
              ?.focus({ preventScroll: true });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {step === "confirm"
                ? `Already saved for ${formatChartDate(entry.date)}. Do you want to add another amount to this date?`
                : `Add another amount for ${formatChartDate(entry.date)}`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {step === "confirm"
                ? `Day ${entry.day}, target ${formatRupees(entry.amount)}.`
                : `It is recorded as a separate transaction. The target stays ${formatRupees(entry.amount)}.`}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {step === "confirm" ? (
            <>
              <DayTransactions year={year} day={entry.day} />
              <div className="text-xs text-slate-500">
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  className="px-0"
                  onClick={() => onUnsave(entry.day)}
                >
                  Mark this day as not saved
                </Button>
                {entry.additionalAmount > 0 && (
                  <p>
                    Additional amounts stay recorded until you reverse them.
                  </p>
                )}
              </div>
              <AlertDialogFooter>
                <AlertDialogCancel>No</AlertDialogCancel>
                <Button type="button" onClick={onYes}>
                  Yes
                </Button>
              </AlertDialogFooter>
            </>
          ) : (
            <AmountForm isAdding={add.isPending} onAdd={addAmount} />
          )}
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}

export default SavedDayDialog;
