import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { useSetStartDate } from "../hooks/useStartDate";
import { formatLongDate } from "../lib/format";
import { endDateOf, isAllowedStart, suggestedStart } from "../lib/startDate";

/** Picks the challenge's first day and shows when it would end. */
function StartDateForm({ range, submitLabel, onSaved }) {
  const [date, setDate] = useState(() => suggestedStart(range));
  const save = useSetStartDate();
  const { minStartDate, maxStartDate } = range.plan;
  const allowed = isAllowedStart(date, range.plan);

  const submit = (event) => {
    event.preventDefault();
    // Not mutate's own callback: that is lost if this form is gone by then
    save.mutateAsync(date).then(onSaved, () => {});
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Start date</span>
        <Input
          type="date"
          required
          min={minStartDate}
          max={maxStartDate}
          value={date}
          onChange={(event) => setDate(event.target.value)}
        />
      </label>
      <p aria-live="polite" className="min-h-10 text-sm text-slate-600">
        {allowed ? (
          <>
            Day 1 is <strong>{formatLongDate(date, true)}</strong>. Your
            challenge ends on{" "}
            <strong>{formatLongDate(endDateOf(date), true)}</strong>.
          </>
        ) : (
          `Choose a date from ${formatLongDate(minStartDate, true)}.`
        )}
      </p>
      <Button type="submit" disabled={!allowed || save.isPending}>
        {save.isPending ? "Saving..." : submitLabel}
      </Button>
    </form>
  );
}

export default StartDateForm;
