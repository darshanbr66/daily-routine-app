import { useState } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

const MIN_REASON = 3;
const MAX_REASON = 300;

/**
 * A button that asks before it acts. `askReason` also asks for a reason,
 * passed to onConfirm. onConfirm returns a promise: the dialog closes when
 * it succeeds and stays open when it fails.
 */
function ConfirmAction({
  label,
  title,
  description,
  confirmLabel = label,
  destructive = false,
  askReason = false,
  disabled = false,
  onConfirm,
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [isPending, setIsPending] = useState(false);

  const change = (next) => {
    if (isPending) return;
    setOpen(next);
    if (next) setReason("");
  };

  const submit = async (event) => {
    event.preventDefault();
    setIsPending(true);
    try {
      await onConfirm(reason.trim());
      setOpen(false);
    } catch {
      // The mutation shows what went wrong
    } finally {
      setIsPending(false);
    }
  };

  const variant = destructive ? "destructive" : "default";

  return (
    <AlertDialog open={open} onOpenChange={change}>
      <AlertDialogTrigger asChild>
        <Button
          size="lg"
          variant={destructive ? "destructive" : "outline"}
          disabled={disabled}
        >
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <form onSubmit={submit} className="contents">
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          {askReason && (
            <label className="space-y-1 text-sm">
              <span className="font-medium">Reason</span>
              <Textarea
                required
                minLength={MIN_REASON}
                maxLength={MAX_REASON}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Seen by administrators only"
              />
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>Keep as is</AlertDialogCancel>
            <Button
              type="submit"
              variant={variant}
              disabled={
                isPending || (askReason && reason.trim().length < MIN_REASON)
              }
            >
              {isPending ? "Please wait..." : confirmLabel}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default ConfirmAction;
