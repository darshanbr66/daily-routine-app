import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

import { useMoney } from "../hooks/useCurrency";
import {
  useExtraTransactions,
  useReverseExtra,
} from "../hooks/useExtraSavings";
import { formatIst } from "../lib/format";
import { describeTransfer } from "../lib/transactions";
import { AllocateForm, DepositForm } from "./ExtraSavingsForms";
import HistoryList from "./HistoryList";
import ReverseButton from "./ReverseButton";

/** Balance, adding money, using it for a day of this year, and the ledger. */
function ExtraSavingsSheet({
  year,
  entries,
  balance,
  initialDay,
  open,
  onOpenChange,
}) {
  const money = useMoney();
  const query = useExtraTransactions(open);
  const reverse = useReverseExtra();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Extra Savings: {money(balance)}</SheetTitle>
          <SheetDescription>
            Money kept aside from the daily challenge. It counts towards the
            challenge only when you use it for a day.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-6 px-4 pb-6">
          <DepositForm />
          <AllocateForm
            year={year}
            entries={entries}
            balance={balance}
            initialDay={initialDay}
          />

          <section className="space-y-2">
            <h3 className="font-semibold">Transactions</h3>
            <HistoryList
              query={query}
              emptyText="No Extra Savings yet."
              renderItem={(item) => (
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p>
                      <strong>{money(item.amount)}</strong>{" "}
                      {describeTransfer(item)}
                      {item.reversed && (
                        <span className="text-slate-500"> (reversed)</span>
                      )}
                    </p>
                    <p className="text-xs text-slate-500">
                      {formatIst(item.at)} · Balance{" "}
                      {money(item.balanceAfter)}
                    </p>
                  </div>
                  {item.type !== "reversal" && !item.reversed && (
                    <ReverseButton
                      id={item.id}
                      label={`${describeTransfer(item)}, ${money(item.amount)}`}
                      reverse={reverse}
                    />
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
