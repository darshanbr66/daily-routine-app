import { Bell, BellOff } from "lucide-react";

import { Button } from "@/components/ui/button";

import { reminderStatus } from "../lib/reminders";

/** One slim line above the chart: whether reminders are on, and settings. */
function ReminderBar({ settings, onOpen }) {
  const Icon = settings.enabled && !settings.pausedUntil ? Bell : BellOff;

  return (
    <div className="mt-3 flex items-center justify-between gap-2 text-sm text-slate-600">
      <p className="flex min-w-0 items-center gap-2">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-indigo-600" />
        <span className="truncate">
          Email reminders:{" "}
          <strong className="text-slate-900">{reminderStatus(settings)}</strong>
        </span>
      </p>
      <Button
        variant="outline"
        size="sm"
        aria-label="Reminder settings"
        onClick={onOpen}
      >
        Settings
      </Button>
    </div>
  );
}

export default ReminderBar;
