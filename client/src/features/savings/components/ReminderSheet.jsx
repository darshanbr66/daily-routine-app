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

import { useSetCurrency } from "../hooks/useCurrency";
import {
  useConfirmReminderCode,
  useSendReminderCode,
  useUpdateReminders,
} from "../hooks/useReminders";
import { CURRENCIES } from "../lib/currency";
import { formatChartDate } from "../lib/format";

const PAUSES = [
  { days: 1, label: "1 day" },
  { days: 7, label: "1 week" },
  { days: 30, label: "30 days" },
];

/** Saved as soon as one is chosen. */
function CurrencySetting({ currency }) {
  const save = useSetCurrency();

  return (
    <label className="block space-y-1">
      <span className="font-semibold">Currency</span>
      <select
        value={save.isPending ? save.variables : currency}
        disabled={save.isPending}
        onChange={(event) => save.mutate(event.target.value)}
        className="h-8 w-full rounded-lg border border-input bg-white px-2"
      >
        {CURRENCIES.map(({ code, name }) => (
          <option key={code} value={code}>
            {code} · {name}
          </option>
        ))}
      </select>
      <span className="block text-xs text-slate-500">
        Only changes how amounts are shown. Nothing is converted.
      </span>
    </label>
  );
}

/** On or off, time and year, saved together. */
function SettingsForm({ settings, range }) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [time, setTime] = useState(settings.time);
  const [year, setYear] = useState(settings.year ?? "");
  const update = useUpdateReminders();

  const years = Array.from(
    { length: range.maxYear - range.minYear + 1 },
    (_, index) => range.minYear + index
  );

  const submit = (event) => {
    event.preventDefault();
    update.mutate({ enabled, time, year: year === "" ? null : Number(year) });
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="flex items-center gap-2 font-semibold">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
          className="size-4 accent-indigo-600"
        />
        Email me when today&apos;s entry isn&apos;t complete
      </label>

      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1">
          <span>Time (IST)</span>
          <Input
            type="time"
            step={300}
            required
            value={time}
            onChange={(event) => setTime(event.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span>Challenge year</span>
          <select
            value={year}
            onChange={(event) => setYear(event.target.value)}
            className="h-8 w-full rounded-lg border border-input bg-white px-2"
          >
            <option value="">Every year</option>
            {years.map((value) => (
              <option key={value} value={value}>
                {value} only
              </option>
            ))}
          </select>
        </label>
      </div>

      <Button type="submit" disabled={update.isPending}>
        {update.isPending ? "Saving..." : "Save"}
      </Button>
    </form>
  );
}

function PauseControls({ pausedUntil }) {
  const update = useUpdateReminders();

  return (
    <section className="space-y-2">
      <h3 className="font-semibold">
        {pausedUntil
          ? `Paused until ${formatChartDate(pausedUntil)}`
          : "Pause for"}
      </h3>
      <div className="flex gap-2">
        {pausedUntil ? (
          <Button
            variant="outline"
            size="sm"
            disabled={update.isPending}
            onClick={() => update.mutate({ pauseDays: 0 })}
          >
            Resume now
          </Button>
        ) : (
          PAUSES.map(({ days, label }) => (
            <Button
              key={days}
              variant="outline"
              size="sm"
              disabled={update.isPending}
              onClick={() => update.mutate({ pauseDays: days })}
            >
              {label}
            </Button>
          ))
        )}
      </div>
    </section>
  );
}

/** Reminders only go to an address its owner has confirmed. */
function ConfirmEmail({ email }) {
  const [code, setCode] = useState("");
  const send = useSendReminderCode();
  const confirm = useConfirmReminderCode();

  const submit = (event) => {
    event.preventDefault();
    confirm.mutate(code);
  };

  return (
    <section className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
      <h3 className="font-semibold">Confirm your email</h3>
      <p>
        We&apos;ll send a 6-digit code to{" "}
        <strong className="break-all">{email}</strong>. Reminders start once
        it&apos;s confirmed.
      </p>
      <Button
        size="sm"
        variant="outline"
        disabled={send.isPending}
        onClick={() => send.mutate()}
      >
        {send.isPending
          ? "Sending..."
          : send.isSuccess
            ? "Send a new code"
            : "Send code"}
      </Button>
      <form onSubmit={submit} className="flex gap-2">
        <Input
          aria-label="6-digit code"
          placeholder="6-digit code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
        <Button type="submit" disabled={confirm.isPending}>
          Confirm
        </Button>
      </form>
    </section>
  );
}

function ReminderSheet({ settings, range, open, onOpenChange }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Savings settings</SheetTitle>
          <SheetDescription>
            Your currency and email reminders. Reminders are one email a day,
            only when today&apos;s entry isn&apos;t complete.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-6 px-4 pb-6">
          <CurrencySetting currency={range.currency} />
          <SettingsForm settings={settings} range={range} />
          {settings.enabled && !settings.emailVerified && (
            <ConfirmEmail email={settings.email} />
          )}
          {settings.enabled && (
            <PauseControls pausedUntil={settings.pausedUntil} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default ReminderSheet;
