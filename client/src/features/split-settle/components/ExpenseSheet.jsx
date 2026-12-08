import { useEffect, useMemo, useState } from "react";
import { FaMinus, FaPlus, FaTrash } from "react-icons/fa";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import LoadingButton from "@/components/common/LoadingButton";

import { useSaveExpense, useSplitPreview } from "../hooks/useSplitExpenses";
import {
  ADJUSTMENTS,
  CATEGORIES,
  DESCRIPTION_MAX,
  NOTES_MAX,
  SPLIT_METHODS,
  buildExpenseBody,
  buildMoneyBody,
  emptyForm,
  formFromExpense,
  previewProblem,
} from "../lib/expenseForm";
import { toast } from "sonner";

import { formatMoney, formatShareUnits, parseShareUnits } from "../lib/money";
import { errorCode, errorMessage } from "../lib/errors";
import { newIdempotencyKey } from "../lib/idempotency";

const field = "h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm disabled:opacity-60";

/**
 * Add or edit a group expense (UI/UX §3.3). Every figure in the summary
 * comes from POST /split/preview (ADR-011 revised); Save is enabled only
 * when the latest preview for exactly the current input succeeded. The
 * server recalculates on save, so the preview is never sent back.
 *
 * One Idempotency-Key per opened sheet: a retry, a double tap or
 * "Save anyway" after POSSIBLE_DUPLICATE reuses it (financial rules CC-11).
 */
function ExpenseSheet({ open, onOpenChange, group, expense }) {
  const [base, setBase] = useState(expense || null); // the version being edited
  const editing = Boolean(base);
  const [form, setForm] = useState(() => (expense ? formFromExpense(expense, group) : emptyForm(group)));
  const [touched, setTouched] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => newIdempotencyKey());
  const [dialog, setDialog] = useState(null); // { type: "duplicate", duplicateOf } | { type: "conflict", current }

  useEffect(() => {
    if (!open) return;
    setBase(expense || null);
    setForm(expense ? formFromExpense(expense, group) : emptyForm(group));
    setTouched(false);
    setDialog(null);
    setIdempotencyKey(newIdempotencyKey());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, expense && expense.id, expense && expense.version]);

  const currency = group.currency;
  const nameOf = useMemo(() => {
    const names = new Map(group.members.map((m) => [m.id, m.displayName]));
    return (id) => names.get(id) || "Former member";
  }, [group.members]);

  // members shown in pickers: active ones, plus anyone already in the expense (frozen if they left)
  const involved = useMemo(() => {
    const ids = new Set();
    if (base) {
      base.payers.forEach((p) => ids.add(p.memberId));
      base.shares.forEach((s) => ids.add(s.memberId));
    }
    return ids;
  }, [base]);
  const pickable = group.members.filter((m) => m.status === "active" || involved.has(m.id));
  const isFrozen = (id) => {
    const member = group.members.find((m) => m.id === id);
    return !member || member.status !== "active";
  };

  const money = buildMoneyBody(form, currency);
  const previewBody = money.ok ? { groupId: group.id, currency, ...money.body } : null;
  const preview = useSplitPreview(open ? previewBody : null);
  const previewCurrent = Boolean(previewBody) && preview.settledFor === JSON.stringify(previewBody);
  const previewReady = previewCurrent && Boolean(preview.data) && !preview.isFetching && !preview.isError && !preview.isPlaceholderData;

  const save = useSaveExpense({ onDone: () => onOpenChange(false) });

  const set = (key) => (value) => setForm((prev) => ({ ...prev, [key]: value }));
  const setIn = (key, id) => (value) => setForm((prev) => ({ ...prev, [key]: { ...prev[key], [id]: value } }));
  const toggle = (key, id) =>
    setForm((prev) => ({ ...prev, [key]: prev[key].includes(id) ? prev[key].filter((x) => x !== id) : [...prev[key], id] }));

  const submit = (confirmDuplicate = false) => {
    setTouched(true);
    const built = buildExpenseBody(form, currency, editing ? { version: base.version } : { confirmDuplicate });
    if (!built.ok || !previewReady) return;
    save.mutate(
      { groupId: group.id, expenseId: editing ? base.id : undefined, body: built.body, idempotencyKey },
      {
        onError: (error) => {
          const code = errorCode(error);
          const details = (error.response && error.response.data && error.response.data.details) || {};
          if (code === "POSSIBLE_DUPLICATE") setDialog({ type: "duplicate", duplicateOf: details.duplicateOf });
          else if (code === "EXPENSE_CONFLICT" && details.current) setDialog({ type: "conflict", current: details.current });
          else toastError(error);
        },
      }
    );
  };

  const details = buildExpenseBody(form, currency).errors;
  const showError = (key) => touched && details[key] && <p className="text-sm text-red-600">{details[key]}</p>;
  const creator = base ? group.members.find((m) => m.id === base.createdByMember) : null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto max-h-[94vh] w-full max-w-4xl overflow-y-auto rounded-t-2xl sm:bottom-4 sm:rounded-2xl">
        <SheetHeader>
          <SheetTitle>{editing ? "Edit expense" : "Add expense"}</SheetTitle>
          <SheetDescription>
            {editing && creator && creator.status !== "active"
              ? `Created by ${creator.displayName} (left the group). Your change will be recorded in the history.`
              : "Amounts are calculated by the server as you type."}
          </SheetDescription>
        </SheetHeader>

        <form
          className="grid gap-6 px-4 pb-6 md:grid-cols-[1fr_20rem]"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit(false);
          }}
        >
          <div className="space-y-5">
            {/* Details */}
            <div className="space-y-2">
              <Label htmlFor="split-exp-desc">Description</Label>
              <Input
                id="split-exp-desc"
                value={form.description}
                maxLength={DESCRIPTION_MAX + 10}
                onChange={(e) => set("description")(e.target.value)}
                placeholder="e.g. Dinner at Toit"
                autoFocus={!editing}
              />
              {showError("description")}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="split-exp-amount">Amount ({currency})</Label>
                <Input
                  id="split-exp-amount"
                  inputMode="decimal"
                  value={form.amount}
                  onChange={(e) => set("amount")(e.target.value)}
                  placeholder="0.00"
                  aria-invalid={touched && Boolean(money.errors.amount)}
                />
                {form.amount && money.errors.amount && <p className="text-sm text-red-600">{money.errors.amount}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="split-exp-date">Date</Label>
                <Input id="split-exp-date" type="date" value={form.expenseDate} onChange={(e) => set("expenseDate")(e.target.value)} />
                {showError("expenseDate")}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="split-exp-category">Category</Label>
              <select id="split-exp-category" className={field} value={form.category} onChange={(e) => set("category")(e.target.value)}>
                {CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.icon} {c.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Paid by */}
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Paid by</legend>
              <div className="flex flex-wrap gap-2">
                {[
                  ["single", "One person"],
                  ["equal", "Split equally between payers"],
                  ["amounts", "Each payer's amount"],
                ].map(([value, label]) => (
                  <Chip key={value} active={form.payerMode === value} onClick={() => set("payerMode")(value)}>
                    {label}
                  </Chip>
                ))}
              </div>
              {form.payerMode === "single" ? (
                <select className={field} value={form.payerId} onChange={(e) => set("payerId")(e.target.value)} aria-label="Who paid">
                  {pickable.map((m) => (
                    <option key={m.id} value={m.id} disabled={isFrozen(m.id) && m.id !== form.payerId}>
                      {m.isMe ? "You" : m.displayName}
                    </option>
                  ))}
                </select>
              ) : (
                <MemberRows
                  members={pickable}
                  selected={form.payerIds}
                  onToggle={(id) => toggle("payerIds", id)}
                  isFrozen={isFrozen}
                  values={form.payerMode === "amounts" ? form.payerAmounts : null}
                  onValue={(id) => setIn("payerAmounts", id)}
                  placeholder="0.00"
                  errors={money.errors}
                  errorPrefix="payer"
                />
              )}
              {touched && money.errors.payers && <p className="text-sm text-red-600">{money.errors.payers}</p>}
            </fieldset>

            {/* Split */}
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Split</legend>
              <div className="flex flex-wrap gap-2">
                {SPLIT_METHODS.map((m) => (
                  <Chip key={m.value} active={form.method === m.value} onClick={() => set("method")(m.value)}>
                    {m.label}
                  </Chip>
                ))}
              </div>
              {form.method === "equal" && (
                <MemberRows members={pickable} selected={form.participants} onToggle={(id) => toggle("participants", id)} isFrozen={isFrozen} />
              )}
              {form.method === "exact" && (
                <MemberInputs members={pickable} values={form.exact} onValue={(id) => setIn("exact", id)} isFrozen={isFrozen} placeholder="0.00" errors={money.errors} prefix="exact" />
              )}
              {form.method === "percentage" && (
                <MemberInputs members={pickable} values={form.percent} onValue={(id) => setIn("percent", id)} isFrozen={isFrozen} placeholder="0" suffix="%" errors={money.errors} prefix="percent" />
              )}
              {form.method === "shares" && (
                <MemberInputs members={pickable} values={form.shares} onValue={(id) => setIn("shares", id)} isFrozen={isFrozen} placeholder="0" stepper errors={money.errors} prefix="shares" />
              )}
              {form.method === "itemized" && <ItemsEditor form={form} setForm={setForm} members={pickable} isFrozen={isFrozen} errors={touched ? money.errors : {}} />}
              {touched && money.errors.split && <p className="text-sm text-red-600">{money.errors.split}</p>}
            </fieldset>

            <div className="space-y-2">
              <Label htmlFor="split-exp-notes">Notes (optional)</Label>
              <textarea
                id="split-exp-notes"
                className="min-h-20 w-full rounded-lg border border-slate-200 p-3 text-sm"
                value={form.notes}
                maxLength={NOTES_MAX + 10}
                onChange={(e) => set("notes")(e.target.value)}
              />
              <p className="text-xs text-slate-500">Everyone in the group can see this. Don't include card numbers, IDs or other sensitive details.</p>
              {showError("notes")}
            </div>
            {editing && (
              <div className="space-y-2">
                <Label htmlFor="split-exp-reason">Reason for the change (optional)</Label>
                <Input id="split-exp-reason" value={form.reason} maxLength={210} onChange={(e) => set("reason")(e.target.value)} placeholder="e.g. Fixed the amount" />
                {showError("reason")}
              </div>
            )}
          </div>

          {/* Live summary (server preview) */}
          <aside className="space-y-3 md:sticky md:top-0 md:self-start">
            <SplitSummary
              currency={currency}
              nameOf={nameOf}
              parseError={!money.ok && form.amount ? Object.values(money.errors)[0] : null}
              empty={!form.amount}
              preview={preview}
              current={previewCurrent}
            />
            <LoadingButton type="submit" loading={save.isPending} disabled={!previewReady} className="min-h-11 w-full">
              {editing ? "Save changes" : "Add expense"}
            </LoadingButton>
            {!previewReady && previewBody && !preview.isError && <p className="text-center text-xs text-slate-500">Waiting for the calculation…</p>}
          </aside>
        </form>

        <Dialog open={dialog?.type === "duplicate"} onOpenChange={(o) => !o && setDialog(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Possible duplicate</DialogTitle>
              <DialogDescription>
                {dialog?.duplicateOf
                  ? `Looks like "${dialog.duplicateOf.description}" for ${previewBody ? formatMoney(previewBody.amountMinor, currency) : "the same amount"} was just added.`
                  : "A very similar expense was just added."}{" "}
                Save this one too?
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2">
              <LoadingButton variant="secondary" className="min-h-11" onClick={() => setDialog(null)}>
                Don't save
              </LoadingButton>
              <LoadingButton
                className="min-h-11"
                loading={save.isPending}
                onClick={() => {
                  setDialog(null);
                  submit(true); // same Idempotency-Key, confirmDuplicate: true
                }}
              >
                Save anyway
              </LoadingButton>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={dialog?.type === "conflict"} onOpenChange={(o) => !o && setDialog(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>This expense changed</DialogTitle>
              <DialogDescription>Someone changed this expense while you were editing.</DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2">
              <LoadingButton variant="secondary" className="min-h-11" onClick={() => onOpenChange(false)}>
                Discard my changes
              </LoadingButton>
              <LoadingButton
                className="min-h-11"
                onClick={() => {
                  const current = dialog.current;
                  setBase(current);
                  setForm(formFromExpense(current, group));
                  setIdempotencyKey(newIdempotencyKey());
                  setDialog(null);
                }}
              >
                Review latest
              </LoadingButton>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </SheetContent>
    </Sheet>
  );
}

const toastError = (error) => toast.error(errorMessage(error));

function Chip({ active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`min-h-11 rounded-xl border px-3 text-sm font-medium ${active ? "border-indigo-600 bg-indigo-50 text-indigo-700" : "border-slate-200 hover:bg-slate-50"}`}
    >
      {children}
    </button>
  );
}

function MemberRows({ members, selected, onToggle, isFrozen, values, onValue, placeholder, errors = {}, errorPrefix }) {
  return (
    <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
      {members.map((m) => {
        const checked = selected.includes(m.id);
        const frozen = isFrozen(m.id);
        return (
          <li key={m.id} className="flex min-h-11 items-center gap-3 px-3 py-1.5">
            <label className="flex flex-1 items-center gap-3 text-sm">
              <input type="checkbox" className="h-5 w-5 accent-indigo-600" checked={checked} disabled={frozen} onChange={() => onToggle(m.id)} />
              <span className={frozen ? "text-slate-400" : ""}>
                {m.isMe ? "You" : m.displayName}
                {frozen && " (left)"}
              </span>
            </label>
            {values && checked && (
              <div className="w-32">
                <Input inputMode="decimal" value={values[m.id] || ""} disabled={frozen} placeholder={placeholder} onChange={(e) => onValue(m.id)(e.target.value)} aria-label={`${m.displayName} paid`} />
                {errors[`${errorPrefix}.${m.id}`] && <p className="text-xs text-red-600">{errors[`${errorPrefix}.${m.id}`]}</p>}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Steps a share text by ±0.5 share (50 share units), via the integer parser — no floats. */
const HALF_SHARE_UNITS = 50;
const stepShares = (text, direction) => {
  const parsed = parseShareUnits(text && text.trim() ? text : "0");
  if (!parsed.ok) return "1";
  return formatShareUnits(Math.max(0, parsed.value + direction * HALF_SHARE_UNITS));
};

function MemberInputs({ members, values, onValue, isFrozen, placeholder, suffix, stepper = false, errors = {}, prefix }) {
  return (
    <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
      {members.map((m) => {
        const frozen = isFrozen(m.id);
        const error = errors[`${prefix}.${m.id}`];
        return (
          <li key={m.id} className="flex min-h-11 flex-wrap items-center gap-2 px-3 py-1.5">
            <span className={`flex-1 text-sm ${frozen ? "text-slate-400" : ""}`}>
              {m.isMe ? "You" : m.displayName}
              {frozen && " (left)"}
            </span>
            {stepper && (
              <button type="button" disabled={frozen} className="flex h-11 w-11 items-center justify-center rounded-lg hover:bg-slate-100" aria-label={`Fewer shares for ${m.displayName}`} onClick={() => onValue(m.id)(stepShares(values[m.id], -1))}>
                <FaMinus aria-hidden="true" />
              </button>
            )}
            <div className="flex w-28 items-center gap-1">
              <Input inputMode="decimal" value={values[m.id] || ""} disabled={frozen} placeholder={placeholder} onChange={(e) => onValue(m.id)(e.target.value)} aria-label={m.displayName} aria-invalid={Boolean(error)} />
              {suffix && <span className="text-sm text-slate-500">{suffix}</span>}
            </div>
            {stepper && (
              <button type="button" disabled={frozen} className="flex h-11 w-11 items-center justify-center rounded-lg hover:bg-slate-100" aria-label={`More shares for ${m.displayName}`} onClick={() => onValue(m.id)(stepShares(values[m.id], 1))}>
                <FaPlus aria-hidden="true" />
              </button>
            )}
            {error && <p className="w-full text-xs text-red-600">{error}</p>}
          </li>
        );
      })}
    </ul>
  );
}

function ItemsEditor({ form, setForm, members, isFrozen, errors }) {
  const update = (index, patch) => setForm((prev) => ({ ...prev, items: prev.items.map((item, i) => (i === index ? { ...item, ...patch } : item)) }));
  return (
    <div className="space-y-3">
      {form.items.map((item, index) => (
        <div key={index} className="space-y-2 rounded-xl border border-slate-200 p-3">
          <div className="flex gap-2">
            <Input value={item.label} placeholder="Item" maxLength={100} onChange={(e) => update(index, { label: e.target.value })} aria-label={`Item ${index + 1} name`} />
            <Input className="w-28" inputMode="decimal" value={item.amount} placeholder="0.00" onChange={(e) => update(index, { amount: e.target.value })} aria-label={`Item ${index + 1} price`} />
            <button
              type="button"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-red-600 hover:bg-red-50 disabled:opacity-40"
              disabled={form.items.length === 1}
              onClick={() => setForm((prev) => ({ ...prev, items: prev.items.filter((_, i) => i !== index) }))}
              aria-label={`Remove item ${index + 1}`}
            >
              <FaTrash aria-hidden="true" />
            </button>
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Who had it">
            {members.map((m) => (
              <Chip
                key={m.id}
                active={item.consumers.includes(m.id)}
                onClick={() =>
                  !isFrozen(m.id) &&
                  update(index, { consumers: item.consumers.includes(m.id) ? item.consumers.filter((x) => x !== m.id) : [...item.consumers, m.id] })
                }
              >
                {m.isMe ? "You" : m.displayName}
              </Chip>
            ))}
          </div>
          {(errors[`item.${index}.label`] || errors[`item.${index}.amount`] || errors[`item.${index}.consumers`]) && (
            <p className="text-xs text-red-600">{errors[`item.${index}.label`] || errors[`item.${index}.amount`] || errors[`item.${index}.consumers`]}</p>
          )}
        </div>
      ))}
      <button
        type="button"
        className="min-h-11 text-sm font-semibold text-indigo-600"
        onClick={() => setForm((prev) => ({ ...prev, items: [...prev.items, { label: "", amount: "", consumers: [] }] }))}
      >
        + Add item
      </button>
      <div className="grid grid-cols-2 gap-2">
        {ADJUSTMENTS.map((a) => (
          <div key={a.key} className="space-y-1">
            <Label htmlFor={`split-adj-${a.key}`} className="text-xs">
              {a.label}
            </Label>
            <Input
              id={`split-adj-${a.key}`}
              inputMode="decimal"
              value={form.adjustments[a.key]}
              placeholder="0.00"
              onChange={(e) => setForm((prev) => ({ ...prev, adjustments: { ...prev.adjustments, [a.key]: e.target.value } }))}
            />
          </div>
        ))}
      </div>
      <p className="text-xs text-slate-500">Tax, service, tip and discount are shared in proportion to each person's items.</p>
    </div>
  );
}

/** Figures exactly as the server preview returned them. */
function SplitSummary({ currency, nameOf, parseError, empty, preview, current }) {
  const box = "rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm";
  if (empty) return <div className={box}>Enter an amount to see the split.</div>;
  if (parseError) return <div className={`${box} text-red-700`}>{parseError}</div>;
  if (preview.isError && current) {
    const offline = !preview.error.response;
    return (
      <div className={`${box} text-red-700`} role="status">
        {offline ? "Can't calculate the split right now. Check your connection." : previewProblem(preview.error, currency) || errorMessage(preview.error)}
      </div>
    );
  }
  if (!preview.data) return <div className={box}>Calculating…</div>;
  const result = preview.data;
  const stale = !current || preview.isFetching || preview.isPlaceholderData;
  const items = result.details && Array.isArray(result.details.members) ? result.details : null;
  return (
    <div className={`${box} space-y-3 ${stale ? "opacity-60" : ""}`} aria-busy={stale} role="status">
      <p className="font-semibold text-slate-900">
        {formatMoney(result.amountMinor, currency)} {stale && <span className="font-normal text-slate-500">· Calculating…</span>}
      </p>
      <div>
        <p className="text-xs font-medium uppercase text-slate-500">Paid</p>
        {result.payers.map((p) => (
          <Row key={p.memberId} name={nameOf(p.memberId)} value={formatMoney(p.paidMinor, currency)} />
        ))}
      </div>
      <div>
        <p className="text-xs font-medium uppercase text-slate-500">{items ? "Items · Tax, tip & discount · Share" : "Shares"}</p>
        {items
          ? items.members.map((m) => (
              <Row
                key={m.memberId}
                name={nameOf(m.memberId)}
                value={`${formatMoney(m.subtotalMinor, currency)} · ${m.adjustmentMinor < 0 ? "−" : "+"} ${formatMoney(m.adjustmentMinor < 0 ? -m.adjustmentMinor : m.adjustmentMinor, currency)} · ${formatMoney(m.shareMinor, currency)}`}
              />
            ))
          : result.shares.map((s) => <Row key={s.memberId} name={nameOf(s.memberId)} value={formatMoney(s.shareMinor, currency)} />)}
      </div>
      {result.warnings.map((w) => (
        <p key={w.code} className="text-xs text-amber-700">
          {w.message}
        </p>
      ))}
    </div>
  );
}

function Row({ name, value }) {
  return (
    <div className="flex justify-between gap-3 py-0.5">
      <span className="truncate text-slate-700">{name}</span>
      <span className="font-medium tabular-nums text-slate-900">{value}</span>
    </div>
  );
}

export default ExpenseSheet;
