import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

import { anotherDayQuestion } from "../lib/daySelection";
import { formatChartDate, formatRupees } from "../lib/format";

/**
 * Asks before saving a day when others are saved already. `entry` is the
 * clicked day, or null while there is nothing to ask. Only Yes saves.
 */
function AnotherDayDialog({ entry, savedDays, onYes, onClose }) {
  return (
    <AlertDialog
      open={Boolean(entry)}
      onOpenChange={(open) => {
        if (!open) onClose();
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
              {anotherDayQuestion(savedDays, entry.day)}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Day {entry.day} is {formatChartDate(entry.date)},{" "}
              {formatRupees(entry.amount)}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction onClick={() => onYes(entry.day)}>
              Yes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}

export default AnotherDayDialog;
