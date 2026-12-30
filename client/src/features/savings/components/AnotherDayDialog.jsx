import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

import { ANOTHER_DAY_QUESTION } from "../lib/daySelection";

/**
 * Asks before saving a day when others are saved already. `entry` is the
 * clicked day, or null while there is nothing to ask. Only Yes saves.
 */
function AnotherDayDialog({ entry, onYes, onClose }) {
  return (
    <AlertDialog
      open={Boolean(entry)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {entry && (
        <AlertDialogContent
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            // Back to the day that was clicked, for keyboard users
            event.preventDefault();
            document
              .getElementById(`savings-day-${entry.day}`)
              ?.focus({ preventScroll: true });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{ANOTHER_DAY_QUESTION}</AlertDialogTitle>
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
