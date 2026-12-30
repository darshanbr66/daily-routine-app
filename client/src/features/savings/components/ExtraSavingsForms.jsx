import { useState } from "react";

import { Button } from "@/components/ui/button";

import { useMoney } from "../hooks/useCurrency";
import { useAllocateExtra, useDepositExtra } from "../hooks/useExtraSavings";
import { formatChartDate } from "../lib/format";
import { MAX_AMOUNT } from "../lib/limits";
import { createRequestKeys } from "../lib/requestKey";
import AmountInput from "./AmountInput";
import DayFigures from "./DayFigures";

export function DepositForm() {
  const [amount, setAmount] = useState("");
  const [keys] = useState(createRequestKeys);
  const deposit = useDepositExtra();

  const submit = (event) => {
    event.preventDefault();
    const details = { amount: Number(amount) };
    deposit.mutate(
      { ...details, requestKey: keys.keyFor(details) },
      {
        onSuccess: () => {
          keys.done();
          setAmount("");
        },
      }
    );
  };

  return (
    <form onSubmit={submit} className="space-y-2">
      <label htmlFor="extra-deposit" className="font-semibold">
        Add money
      </label>
      <div className="flex gap-2">
        <AmountInput
          id="extra-deposit"
          max={MAX_AMOUNT}
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
        />
        <Button type="submit" disabled={deposit.isPending}>
          {deposit.isPending ? "Adding..." : "Add"}
        </Button>
      </div>
    </form>
  );
}

/**
 * Uses the balance for one unticked day. The full amount ticks the day;
 * less is kept for it, and the day stays unticked until the rest is in.
 * `initialDay` is the day chosen at first, if any.
 */
export function AllocateForm({ year, entries, balance, initialDay }) {
  const money = useMoney();
  const [day, setDay] = useState(String(initialDay ?? ""));
  // null: not typed yet, so as much as the day needs and the balance has
  const [typedAmount, setTypedAmount] = useState(null);
  const [keys] = useState(createRequestKeys);
  const allocate = useAllocateExtra();

  const openDays = entries.filter((entry) => !entry.saved);
  const selected = openDays.find((entry) => entry.day === Number(day));
  const needed = selected?.outstandingAmount ?? 0;
  const amount =
    typedAmount ?? (selected ? String(Math.min(needed, balance)) : "");

  const chooseDay = (event) => {
    setDay(event.target.value);
    setTypedAmount(null);
  };

  const submit = (event) => {
    event.preventDefault();
    const details = { year, day: selected.day, amount: Number(amount) };
    allocate.mutate(
      { ...details, requestKey: keys.keyFor(details) },
      {
        onSuccess: () => {
          keys.done();
          setDay("");
          setTypedAmount(null);
        },
      }
    );
  };

  return (
    <form onSubmit={submit} className="space-y-2">
      <label htmlFor="extra-day" className="font-semibold">
        Use for a day in {year}
      </label>

      {balance === 0 ? (
        <p className="text-slate-500">Add money first.</p>
      ) : (
        <>
          <select
            id="extra-day"
            required
            value={selected ? day : ""}
            onChange={chooseDay}
            className="h-8 w-full rounded-lg border border-input bg-white px-2"
          >
            <option value="">Choose an unsaved day</option>
            {openDays.map((entry) => (
              <option key={entry.day} value={entry.day}>
                {formatChartDate(entry.date)} · {money(entry.amount)}
                {entry.extraAmount > 0 &&
                  ` (${money(entry.outstandingAmount)} left)`}
              </option>
            ))}
          </select>

          <div className="flex gap-2">
            <AmountInput
              aria-label="Amount to use"
              max={selected ? Math.min(needed, balance) : balance}
              value={amount}
              onChange={(event) => setTypedAmount(event.target.value)}
            />
            <Button type="submit" disabled={allocate.isPending}>
              {allocate.isPending ? "Using..." : "Use"}
            </Button>
          </div>

          {selected && <DayFigures entry={selected} />}
          {selected && (
            <p className="text-xs text-slate-500">
              {Number(amount) >= needed
                ? "This fills the day, so it will be ticked."
                : `The day needs ${money(needed)}. With less, the money is kept for it and it stays unticked.`}
            </p>
          )}
        </>
      )}
    </form>
  );
}
