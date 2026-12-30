import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

import { useAudience } from "../hooks/useAnnouncements";

/** onSchedule(date or null for now) returns a promise. */
function ScheduleDialog({ announcementId, open, onOpenChange, onSchedule }) {
  const [when, setWhen] = useState("now");
  const [time, setTime] = useState("");
  const [isPending, setIsPending] = useState(false);
  const { data } = useAudience(open ? announcementId : null, "");

  const submit = async (event) => {
    event.preventDefault();
    setIsPending(true);
    try {
      await onSchedule(when === "now" ? null : new Date(time).toISOString());
    } catch {
      // The mutation shows what went wrong
    } finally {
      setIsPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="contents">
          <DialogHeader>
            <DialogTitle>Send this announcement?</DialogTitle>
            <DialogDescription>
              {data
                ? `${data.eligible} ${data.eligible === 1 ? "person" : "people"} can receive it now.`
                : "Counting recipients..."}{" "}
              Emails go out in batches, so it can take hours or days. Emails
              already sent can&apos;t be taken back.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="when"
                checked={when === "now"}
                onChange={() => setWhen("now")}
                className="size-4 accent-indigo-600"
              />
              Start now (within 5 minutes)
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="when"
                checked={when === "later"}
                onChange={() => setWhen("later")}
                className="size-4 accent-indigo-600"
              />
              Start later
            </label>
            {when === "later" && (
              <Input
                type="datetime-local"
                aria-label="Date and time, in your time zone"
                required
                value={time}
                onChange={(event) => setTime(event.target.value)}
              />
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => onOpenChange(false)}
            >
              Keep as draft
            </Button>
            <Button type="submit" disabled={isPending || !data}>
              {isPending ? "Please wait..." : when === "now" ? "Send" : "Schedule"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default ScheduleDialog;
