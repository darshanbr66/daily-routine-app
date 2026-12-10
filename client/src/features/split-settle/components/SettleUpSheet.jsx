import { useEffect, useMemo, useState } from "react";
import { FaCheckCircle } from "react-icons/fa";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import LoadingButton from "@/components/common/LoadingButton";

import { useRecordSettlement } from "../hooks/useSplitSettlements";
import { errorCode, errorMessage } from "../lib/errors";
import { newIdempotencyKey } from "../lib/idempotency";
import { minorToInput, parseMoney } from "../lib/money";
import { nameIndex } from "../lib/balanceView";
import { METHOD_OPTIONS, resultText } from "../lib/settlementView";

const field = "h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm disabled:opacity-60";

/**
 * Settle up (UI/UX §3.5) and waivers (F4). `mode` is "payment" or
 * "waiver"; `preset` = { fromMemberId, toMemberId, amountMinor } (for a
 * waiver, from = debtor, to = creditor). The amount is prefilled and
 * editable. Overpayment needs an explicit acknowledgement. The result
 * screen is honest about the pending state. One Idempotency-Key per
 * distinct request body, so a retry after a timeout is the same request.
 */
function SettleUpSheet({ open, onOpenChange, group, mode = "payment", preset }) {
  const me = group.me && group.me.memberId;
  const currency = group.currency;
  const name = nameIndex(group);
  const active = group.members.filter((m) => m.status === "active");
  const waiver = mode === "waiver";

  const [form, setForm] = useState(null);
  const [overpay, setOverpay] = useState({ needed: false, acknowledged: false });
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open) return;
    setForm({
      from: (preset && preset.fromMemberId) || "",
      to: (preset && preset.toMemberId) || "",
      amount: preset && Number.isSafeInteger(preset.amountMinor) ? minorToInput(preset.amountMinor, currency) : "",
      method: "upi",
      reference: "",
      note: "",
      confirmNow: false,
    });
    setOverpay({ needed: false, acknowledged: false });
    setResult(null);
    setError(null);
  }, [open, preset, currency]);

  const save = useRecordSettlement({ onDone: (res) => setResult(res.settlement) });
  const parsed = form ? parseMoney(form.amount, currency) : { ok: false };
  // the person who would confirm: receiver of a payment, creditor of a waiver
  const confirmer = form ? form.to : "";
  const canConfirmNow = Boolean(form && me && String(confirmer) === String(me));
  const iAmParty = Boolean(form && me && (String(form.from) === String(me) || String(form.to) === String(me)));

  const body = useMemo(() => {
    if (!form || !parsed.ok || !form.from || !form.to) return null;
    if (waiver) {
      return {
        debtorMemberId: form.from,
        creditorMemberId: form.to,
        amountMinor: parsed.value,
        currency,
        ...(form.note.trim() ? { note: form.note.trim() } : {}),
        ...(canConfirmNow && form.confirmNow ? { confirmNow: true } : {}),
      };
    }
    return {
      fromMemberId: form.from,
      toMemberId: form.to,
      amountMinor: parsed.value,
      currency,
      method: form.method,
      ...(form.reference.trim() ? { reference: form.reference.trim() } : {}),
      ...(canConfirmNow && form.confirmNow ? { confirmNow: true } : {}),
      ...(overpay.acknowledged ? { allowOverpayment: true } : {}),
    };
  }, [form, parsed.ok, parsed.value, waiver, currency, canConfirmNow, overpay.acknowledged]);
  const bodyText = body ? JSON.stringify(body) : null;
  const idempotencyKey = useMemo(() => (bodyText ? newIdempotencyKey() : null), [bodyText]);

  if (!form) return null;
  const set = (key) => (value) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (key === "amount" || key === "from" || key === "to") setOverpay({ needed: false, acknowledged: false });
    setError(null);
  };

  const submit = () => {
    if (!body) return;
    if (waiver && !iAmParty) return setError("Only the two people involved can forgive or ask to forgive a debt.");
    save.mutate(
      { groupId: group.id, body, idempotencyKey, waiver },
      {
        onError: (err) => {
          if (errorCode(err) === "OVERPAYMENT_CONFIRMATION_REQUIRED") setOverpay({ needed: true, acknowledged: false });
          setError(errorMessage(err));
        },
      }
    );
    return undefined;
  };

  const title = waiver ? (String(form.to) === String(me) ? "Forgive debt" : "Ask to forgive") : "Settle up";
  const done = result ? resultText(result, group, me) : null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto max-h-[94vh] w-full max-w-lg overflow-y-auto rounded-t-2xl sm:bottom-4 sm:rounded-2xl">
        <SheetHeader>
          <SheetTitle>{done ? done.title : title}</SheetTitle>
          <SheetDescription>
            {done
              ? done.body
              : waiver
                ? "Forgiving reduces what is owed without any money changing hands. The person owed must agree."
                : "Record a payment made outside the app. The person who received it confirms it."}
          </SheetDescription>
        </SheetHeader>

        {done ? (
          <div className="space-y-4 px-4 pb-6">
            <p className="flex items-center gap-2 text-emerald-700">
              <FaCheckCircle aria-hidden="true" /> {result.status === "confirmed" ? "Balances are updated." : "Nothing changes until it's confirmed."}
            </p>
            <LoadingButton className="min-h-11 w-full" onClick={() => onOpenChange(false)}>
              Done
            </LoadingButton>
          </div>
        ) : (
          <form
            className="space-y-4 px-4 pb-6"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="settle-from">{waiver ? "Who owes" : "Who paid"}</Label>
                <select id="settle-from" className={field} value={form.from} onChange={(e) => set("from")(e.target.value)}>
                  <option value="">Choose…</option>
                  {active.map((m) => (
                    <option key={m.id} value={m.id}>
                      {name(m.id)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="settle-to">{waiver ? "Who is owed" : "Who received"}</Label>
                <select id="settle-to" className={field} value={form.to} onChange={(e) => set("to")(e.target.value)}>
                  <option value="">Choose…</option>
                  {active.map((m) => (
                    <option key={m.id} value={m.id}>
                      {name(m.id)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <Label htmlFor="settle-amount">Amount ({currency})</Label>
              <Input id="settle-amount" inputMode="decimal" value={form.amount} onChange={(e) => set("amount")(e.target.value)} aria-invalid={Boolean(form.amount) && !parsed.ok} />
              {form.amount && !parsed.ok && <p className="mt-1 text-xs text-red-600">{parsed.message}</p>}
              <p className="mt-1 text-xs text-slate-500">Partial amounts are fine.</p>
            </div>

            {!waiver && (
              <fieldset>
                <legend className="text-sm font-medium">Method</legend>
                <div className="mt-1 flex flex-wrap gap-2" role="radiogroup">
                  {METHOD_OPTIONS.map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      role="radio"
                      aria-checked={form.method === m.value}
                      onClick={() => set("method")(m.value)}
                      className={`min-h-11 rounded-full border px-4 text-sm ${form.method === m.value ? "border-indigo-600 bg-indigo-50 font-semibold text-indigo-700" : "border-slate-200 text-slate-700"}`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}

            {waiver ? (
              <div>
                <Label htmlFor="settle-note">Note (optional)</Label>
                <Input id="settle-note" maxLength={300} value={form.note} onChange={(e) => set("note")(e.target.value)} />
              </div>
            ) : (
              <div>
                <Label htmlFor="settle-ref">Reference (optional)</Label>
                <Input id="settle-ref" maxLength={60} value={form.reference} placeholder="e.g. UPI ref 4321" onChange={(e) => set("reference")(e.target.value)} />
              </div>
            )}

            {canConfirmNow && (
              <label className="flex min-h-11 items-center gap-3 text-sm">
                <input type="checkbox" className="h-5 w-5" checked={form.confirmNow} onChange={(e) => set("confirmNow")(e.target.checked)} />
                {waiver ? "I forgive this now" : "I confirm I received this money"}
              </label>
            )}

            {overpay.needed && !waiver && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
                <p>This is more than is owed between you. Record it only if that much really changed hands.</p>
                <label className="mt-2 flex min-h-11 items-center gap-3">
                  <input type="checkbox" className="h-5 w-5" checked={overpay.acknowledged} onChange={(e) => setOverpay({ needed: true, acknowledged: e.target.checked })} />
                  Yes, record an overpayment
                </label>
              </div>
            )}

            {error && !overpay.needed && (
              <p className="text-sm text-red-600" role="alert">
                {error}
              </p>
            )}

            <LoadingButton type="submit" className="min-h-11 w-full" loading={save.isPending} disabled={!body || (overpay.needed && !overpay.acknowledged)}>
              {waiver ? (canConfirmNow && form.confirmNow ? "Forgive" : "Send request") : "Record payment"}
            </LoadingButton>
          </form>
        )}
      </SheetContent>
    </Sheet>
  );
}

export default SettleUpSheet;
