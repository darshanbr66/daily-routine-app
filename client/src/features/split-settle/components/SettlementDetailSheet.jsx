import { useEffect, useMemo, useState } from "react";
import dayjs from "dayjs";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import LoadingButton from "@/components/common/LoadingButton";

import { useSettlement, useSettlementAction, useTransitions } from "../hooks/useSplitSettlements";
import { useFinancialsHidden } from "../hooks/useSplitFinancials";
import { useEmailInvite } from "../hooks/useSplitAccount";
import { errorCode, errorMessage } from "../lib/errors";
import { newIdempotencyKey } from "../lib/idempotency";
import { minorToInput, parseMoney } from "../lib/money";
import { nameIndex } from "../lib/balanceView";
import { HISTORY_NOTE, PENDING_BALANCE_NOTE, placeholderNote, reasonError, reminderState, REVERSAL_EXPLANATION, settlementRow } from "../lib/settlementView";

const CHIP = { pending: "bg-slate-100 text-slate-700", confirmed: "bg-emerald-50 text-emerald-700", closed: "bg-slate-100 text-slate-500" };
const TRANSITION_TEXT = { pending: "recorded", confirmed: "confirmed", rejected: "rejected", cancelled: "cancelled" };

/**
 * One settlement (§3.5a): state chip naming the confirmer, timeline of
 * transitions, and the actions the server allows this viewer
 * (`permissions`). Reject / cancel / report-a-mistake ask for a reason.
 * No countdowns or automatic outcomes are ever mentioned (C8).
 */
function SettlementDetailSheet({ open, onOpenChange, group, settlementId, onRecordPayment }) {
  const hiddenOnClient = useFinancialsHidden(group.id);
  const query = useSettlement(group.id, settlementId, { enabled: open });
  const timeline = useTransitions(group.id, settlementId, { enabled: open });
  const [dialog, setDialog] = useState(null); // "reject" | "cancel" | "reversal"
  const [overpay, setOverpay] = useState(false);
  const action = useSettlementAction({ onDone: () => setDialog(null) });
  const emailInvite = useEmailInvite();
  const remindKey = useMemo(() => (open ? newIdempotencyKey() : null), [open]);
  // a new key once the body gains allowOverpayment (a different request)
  const confirmKey = useMemo(() => (open ? `${newIdempotencyKey()}${overpay ? "o" : ""}` : null), [open, overpay]);

  useEffect(() => {
    if (!open) {
      setDialog(null);
      setOverpay(false);
    }
  }, [open]);

  const raw = query.data;
  const s = raw && hiddenOnClient ? { ...raw, amountMinor: null, financialsHidden: true, reversibleMinor: null } : raw;
  const name = nameIndex(group);
  const row = s ? settlementRow(s, group) : null;
  const p = (s && s.permissions) || {};
  const placeholder = s ? placeholderNote(s, group) : null;

  const confirm = () =>
    action.mutate(
      { groupId: group.id, settlementId, action: "confirm", body: overpay ? { allowOverpayment: true } : {}, idempotencyKey: confirmKey, quiet: true },
      { onError: (err) => (errorCode(err) === "OVERPAYMENT_CONFIRMATION_REQUIRED" ? setOverpay(true) : null) }
    );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto max-h-[94vh] w-full max-w-lg overflow-y-auto rounded-t-2xl sm:bottom-4 sm:rounded-2xl">
        <SheetHeader>
          <SheetTitle>{row ? row.headline : "Settlement"}</SheetTitle>
          <SheetDescription className="text-base font-semibold tabular-nums text-slate-900">{row ? row.amount || "Amount hidden while balances are checked" : ""}</SheetDescription>
        </SheetHeader>
        {!s ? (
          <div className="space-y-2 px-4 pb-6">
            {query.isError ? <p className="text-sm text-slate-700">{errorMessage(query.error)}</p> : <Skeleton className="h-24 w-full rounded-xl" />}
          </div>
        ) : (
          <div className="space-y-4 px-4 pb-6">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${CHIP[row.chip.tone]}`}>{row.chip.text}</span>
              {row.chip.since && <span className="text-xs text-slate-500">{row.chip.since}</span>}
              {row.method && <span className="text-xs text-slate-500">· {row.method}</span>}
            </div>
            {s.reference && <p className="text-sm text-slate-600">Reference: {s.reference}</p>}
            {s.note && <p className="text-sm text-slate-600">{s.kind === "reversal" ? "Reason" : "Note"}: {s.note}</p>}
            {s.status === "pending" && <p className="text-sm text-slate-600">{PENDING_BALANCE_NOTE(name(s.confirmerMemberId))}</p>}
            {placeholder && (
              <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
                <p>{placeholder}</p>
                {group.access === "active" && (
                  <LoadingButton
                    variant="secondary"
                    className="mt-2 min-h-11"
                    loading={emailInvite.isPending}
                    onClick={() => emailInvite.mutate({ groupId: group.id, memberId: s.confirmerMemberId })}
                  >
                    Email invite
                  </LoadingButton>
                )}
              </div>
            )}
            {p.canRemind && (
              <div>
                <LoadingButton
                  variant="secondary"
                  className="min-h-11"
                  disabled={reminderState(s).disabled}
                  loading={action.isPending && action.variables && action.variables.action === "remind"}
                  onClick={() => action.mutate({ groupId: group.id, settlementId, action: "remind", body: {}, idempotencyKey: remindKey })}
                >
                  Remind {name(s.confirmerMemberId)}
                </LoadingButton>
                {reminderState(s).note && <p className="mt-1 text-xs text-slate-500">{reminderState(s).note}</p>}
              </div>
            )}

            {overpay && (
              <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
                Balances changed since this was recorded: it is now more than is owed. Confirm again only if that much really changed hands.
              </p>
            )}
            {(p.canConfirm || p.canReject || p.canCancel || p.canRequestReversal) && (
              <div className="flex flex-wrap gap-2">
                {p.canConfirm && (
                  <LoadingButton className="min-h-11" loading={action.isPending && action.variables && action.variables.action === "confirm"} onClick={confirm}>
                    {overpay ? "Confirm overpayment" : s.kind === "payment" ? "Yes, confirm" : "Yes, agree"}
                  </LoadingButton>
                )}
                {p.canReject && (
                  <LoadingButton variant="secondary" className="min-h-11" onClick={() => setDialog("reject")}>
                    Reject
                  </LoadingButton>
                )}
                {p.canCancel && (
                  <LoadingButton variant="secondary" className="min-h-11" onClick={() => setDialog("cancel")}>
                    Cancel
                  </LoadingButton>
                )}
                {p.canRequestReversal && !s.reversalPending && s.reversibleMinor !== 0 && (
                  <LoadingButton variant="secondary" className="min-h-11" onClick={() => setDialog("reversal")}>
                    Report a mistake
                  </LoadingButton>
                )}
              </div>
            )}
            {s.reversalPending && <p className="text-sm text-slate-600">A request to undo this is waiting for confirmation.</p>}

            <section aria-labelledby="settle-timeline">
              <h3 id="settle-timeline" className="text-sm font-semibold text-slate-900">
                History
              </h3>
              <ol className="mt-2 space-y-2 border-l border-slate-200 pl-4">
                {(timeline.data || []).map((t) => (
                  <li key={`${t.to}-${t.at}`} className="text-sm">
                    <span className="font-medium text-slate-800">{name(t.actorMemberId)}</span> {TRANSITION_TEXT[t.to] || t.to}
                    <span className="text-slate-500"> · {dayjs(t.at).format("D MMM YYYY, HH:mm")}</span>
                    {t.reason && <p className="text-slate-600">“{t.reason}”</p>}
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}

        <ReasonDialog
          open={dialog === "reject" || dialog === "cancel"}
          onOpenChange={(o) => !o && setDialog(null)}
          title={dialog === "reject" ? "Reject this?" : "Cancel this?"}
          confirmLabel={dialog === "reject" ? "Reject" : "Cancel it"}
          pending={action.isPending}
          onSubmit={({ reason, idempotencyKey }) => action.mutate({ groupId: group.id, settlementId, action: dialog, body: { reason }, idempotencyKey })}
        />
        {s && (
          <ReversalDialog
            open={dialog === "reversal"}
            onOpenChange={(o) => !o && setDialog(null)}
            settlement={s}
            other={name(String(s.fromMemberId) === String(group.me && group.me.memberId) ? s.toMemberId : s.fromMemberId)}
            currency={group.currency}
            pending={action.isPending}
            onRecordPayment={onRecordPayment}
            onSubmit={({ reason, amountMinor, idempotencyKey }) => action.mutate({ groupId: group.id, settlementId, action: "reversal", body: { reason, amountMinor }, idempotencyKey })}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function ReasonDialog({ open, onOpenChange, title, confirmLabel, pending, onSubmit, children, extraValid = true, extra = {} }) {
  const [reason, setReason] = useState("");
  const idempotencyKey = useMemo(() => (open ? newIdempotencyKey() : null), [open]);
  useEffect(() => {
    if (open) setReason("");
  }, [open]);
  const err = reasonError(reason);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{HISTORY_NOTE}</DialogDescription>
        </DialogHeader>
        {children}
        <div>
          <Label htmlFor="settle-reason">Reason</Label>
          <Textarea id="settle-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={Boolean(reason) && Boolean(err)} />
          {reason && err && <p className="mt-1 text-xs text-red-600">{err}</p>}
        </div>
        <DialogFooter className="gap-2">
          <LoadingButton variant="secondary" className="min-h-11" onClick={() => onOpenChange(false)} disabled={pending}>
            Back
          </LoadingButton>
          <LoadingButton className="min-h-11" loading={pending} disabled={Boolean(err) || !extraValid} onClick={() => onSubmit({ reason: reason.trim(), idempotencyKey, ...extra })}>
            {confirmLabel}
          </LoadingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Report a mistake" (C10): asks the other party to agree before anything is undone. */
function ReversalDialog({ open, onOpenChange, settlement, other, currency, pending, onSubmit, onRecordPayment }) {
  const [amount, setAmount] = useState("");
  useEffect(() => {
    if (open) setAmount(Number.isSafeInteger(settlement.reversibleMinor) ? minorToInput(settlement.reversibleMinor, currency) : "");
  }, [open, settlement.reversibleMinor, currency]);
  const parsed = parseMoney(amount, currency);
  return (
    <ReasonDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Report a mistake"
      confirmLabel="Send request"
      pending={pending}
      extraValid={parsed.ok}
      extra={parsed.ok ? { amountMinor: parsed.value } : {}}
      onSubmit={onSubmit}
    >
      <p className="text-sm text-slate-700">{REVERSAL_EXPLANATION(other)}</p>
      <div>
        <Label htmlFor="reversal-amount">Amount to undo ({currency})</Label>
        <Input id="reversal-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        {amount && !parsed.ok && <p className="mt-1 text-xs text-red-600">{parsed.message}</p>}
      </div>
      {settlement.kind === "payment" && onRecordPayment && (
        <button type="button" className="min-h-11 text-left text-sm font-medium text-indigo-600 underline" onClick={() => onRecordPayment(settlement)}>
          Money was actually paid back? Record a payment instead.
        </button>
      )}
    </ReasonDialog>
  );
}

export default SettlementDetailSheet;
