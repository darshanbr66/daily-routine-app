import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

import {
  useExtraTransactions,
  useReverseExtra,
} from "../hooks/useExtraSavings";
import { formatChartDate, formatIst, formatRupees } from "../lib/format";
import { AllocateForm, DepositForm } from "./ExtraSavingsForms";
import HistoryList from "./HistoryList";

const describe = ({ type, date }) => {
  if (type === "deposit") return "Added";
  if (type === "allocation") return `Used for ${formatChartDate(date)}`;
  return date ? `Returned from ${formatChartDate(date)}` : "Deposit reversed";
};

/** A second click confirms: reversing moves money. */
function ReverseButton({ item }) {
  const [asking, setAsking] = useState(false);
  const reverse = useReverseExtra();

  if (!asking) {
    return (
      <Button
        variant="ghost"
        size="xs"
        aria-label={`Reverse: ${describe(item)}, ${formatRupees(item.amount)}`}
        onClick={() => setAsking(true)}
      >
        Reverse
      </Button>
    );
  }

  return (
    <span className="flex gap-1">
      <Button
        variant="destructive"
        size="xs"
        autoFocus
        disabled={reverse.isPending}
        onClick={() =>
          reverse.mutate(item.id, { onSettled: () => setAsking(false) })
        }
      >
        Confirm
      </Button>
      <Button variant="ghost" size="xs" onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </span>
  );
}

/** Balance, adding money, using it for a day of this year, and the ledger. */
function ExtraSavingsSheet({ year, entries, balance, open, onOpenChange }) {
  const query = useExtraTransactions(open);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Extra Savings: {formatRupees(balance)}</SheetTitle>
          <SheetDescription>
            Money kept aside from the daily challenge. It counts towards the
            challenge only when you use it for a day.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-6 px-4 pb-6">
          <DepositForm />
          <AllocateForm year={year} entries={entries} balance={balance} />

          <section className="space-y-2">
            <h3 className="font-semibold">Transactions</h3>
            <HistoryList
              query={query}
              emptyText="No Extra Savings yet."
              renderItem={(item) => (
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p>
                      <strong>{formatRupees(item.amount)}</strong>{" "}
                      {describe(item)}
                      {item.reversed && (
                        <span className="text-slate-500"> (reversed)</span>
                      )}
                    </p>
                    <p className="text-xs text-slate-500">
                      {formatIst(item.at)} · Balance{" "}
                      {formatRupees(item.balanceAfter)}
                    </p>
                  </div>
                  {item.type !== "reversal" && !item.reversed && (
                    <ReverseButton item={item} />
                  )}
                </div>
              )}
            />
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default ExtraSavingsSheet;
