import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import { formatLongDate } from "../lib/format";
import StartDateForm from "./StartDateForm";

/** One slim line: the challenge's dates, changeable until the first save. */
function ChallengeBar({ range, entries, onChanged }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="mt-3 flex items-center justify-between gap-2 text-sm text-slate-600">
      <p>
        Challenge:{" "}
        <strong className="text-slate-900">
          {formatLongDate(entries[0].date, true)} –{" "}
          {formatLongDate(entries.at(-1).date, true)}
        </strong>
      </p>
      {!range.plan.locked && (
        <>
          <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
            Change start date
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Change the start date</DialogTitle>
                <DialogDescription>
                  Possible until you save your first day. After that it stays
                  fixed.
                </DialogDescription>
              </DialogHeader>
              <StartDateForm
                range={range}
                submitLabel="Save start date"
                onSaved={() => {
                  setOpen(false);
                  onChanged();
                }}
              />
            </DialogContent>
          </Dialog>
        </>
      )}
    </div>
  );
}

export default ChallengeBar;
