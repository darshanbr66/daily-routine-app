import { useMemo } from "react";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import LoadingButton from "@/components/common/LoadingButton";

import { newIdempotencyKey } from "../lib/idempotency";

/**
 * Confirmation for consequential actions. A new Idempotency-Key is made
 * each time the dialog opens and passed to onConfirm, so pressing the
 * button again after a timeout retries the SAME request.
 */
function ConfirmActionDialog({ open, onOpenChange, title, description, confirmLabel, variant = "danger", pending, onConfirm, children }) {
  const idempotencyKey = useMemo(() => (open ? newIdempotencyKey() : null), [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children}
        <DialogFooter className="gap-2">
          <LoadingButton variant="secondary" className="min-h-11" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </LoadingButton>
          <LoadingButton variant={variant} className="min-h-11" loading={pending} onClick={() => onConfirm(idempotencyKey)}>
            {confirmLabel}
          </LoadingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default ConfirmActionDialog;
