import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { useAllocateExtra, useDepositExtra } from "../hooks/useExtraSavings";
import { formatChartDate, formatRupees } from "../lib/format";
import { createRequestKeys } from "../lib/requestKey";

const MAX_DEPOSIT = 10_000_000;

/** Whole rupees, as in the challenge. The browser checks min and max. */
function AmountInput(props) {
  return (
    <Input
      type="number"
      inputMode="numeric"
      min={1}
      step={1}
      required
      placeholder="Rs."
      {...props}
    />
  );
}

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
          max={MAX_DEPOSIT}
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
 */
export function AllocateForm({ year, entries, balance }) {
  const [day, setDay] = useState("");
  const [amount, setAmount] = useState("");
  const [keys] = useState(createRequestKeys);
  const allocate = useAllocateExtra();

  const openDays = entries.filter((entry) => !entry.saved);
  const selected = openDays.find((entry) => entry.day === Number(day));
  const needed = selected ? selected.amount - selected.extraAmount : 0;

  const chooseDay = (event) => {
    const entry = openDays.find(
      (item) => item.day === Number(event.target.value)
    );
    setDay(event.target.value);
    setAmount(
      entry ? String(Math.min(entry.amount - entry.extraAmount, balance)) : ""
    );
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
          setAmount("");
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
                {formatChartDate(entry.date)} · {formatRupees(entry.amount)}
                {entry.extraAmount > 0 &&
                  ` (${formatRupees(entry.amount - entry.extraAmount)} left)`}
              </option>
            ))}
          </select>

          <div className="flex gap-2">
            <AmountInput
              aria-label="Amount to use"
              max={selected ? Math.min(needed, balance) : balance}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
            <Button type="submit" disabled={allocate.isPending}>
              {allocate.isPending ? "Using..." : "Use"}
            </Button>
          </div>

          {selected && (
            <p className="text-xs text-slate-500">
              {Number(amount) >= needed
                ? "This fills the day, so it will be ticked."
                : `The day needs ${formatRupees(needed)}. With less, the money is kept for it and it stays unticked.`}
            </p>
          )}
        </>
      )}
    </form>
  );
}
