import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import dayjs from "dayjs";
import { FaPlus, FaUser } from "react-icons/fa";

import PageHeader from "@/components/common/PageHeader";
import LoadingButton from "@/components/common/LoadingButton";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";

import { usePersonalExpenseAction, usePersonalExpenses } from "../hooks/useSplitOverview";
import { CATEGORIES, categoryOf } from "../lib/expenseForm";
import { errorCode, errorMessage } from "../lib/errors";
import { newIdempotencyKey } from "../lib/idempotency";
import { formatMoney, minorToInput, parseMoney } from "../lib/money";

const field = "h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm";

/**
 * Personal expenses (Phase 7.4; FR-7.1): only you see them and they never
 * affect any balance. They count towards "my spending" in Insights.
 */
function SplitPersonalPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [showDeleted, setShowDeleted] = useState(false);
  const [editing, setEditing] = useState(null); // null | {} | expense
  const query = usePersonalExpenses(showDeleted);
  const action = usePersonalExpenseAction();
  const items = ((query.data && query.data.pages) || []).flatMap((p) => p.items || []);

  useEffect(() => {
    if (searchParams.get("add") === "1") {
      setEditing({});
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <PageHeader
        title="Personal expenses"
        description="Just for you: never shared and never part of any balance."
        icon={FaUser}
        action={
          <LoadingButton className="min-h-11" onClick={() => setEditing({})}>
            <FaPlus aria-hidden="true" /> Add
          </LoadingButton>
        }
      />
      <label className="flex min-h-11 items-center gap-2 text-sm text-slate-600">
        <input type="checkbox" className="h-5 w-5 accent-indigo-600" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} />
        Show deleted
      </label>
      {query.isLoading && <Skeleton className="h-40 w-full rounded-2xl" />}
      {query.isError && <p className="text-sm text-slate-700">{errorMessage(query.error)}</p>}
      {!query.isLoading && items.length === 0 && <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-500">No personal expenses yet.</p>}
      {items.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
          {items.map((e) => {
            const deleted = e.status === "deleted";
            return (
              <li key={e.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
                <button type="button" className="min-w-0 flex-1 text-left" disabled={deleted} onClick={() => setEditing(e)}>
                  <span className={`block truncate font-medium ${deleted ? "text-slate-400 line-through" : "text-slate-900"}`}>
                    {categoryOf(e.category).icon} {e.description}
                  </span>
                  <span className="block text-xs text-slate-500">{dayjs(e.expenseDate).format("D MMM YYYY")}{deleted ? " · Deleted" : ""}</span>
                </button>
                <span className="shrink-0 font-semibold tabular-nums">{formatMoney(e.amountMinor, e.currency)}</span>
                {deleted && (
                  <LoadingButton variant="secondary" className="min-h-11" onClick={() => action.mutate({ action: "restore", id: e.id, version: e.version, idempotencyKey: newIdempotencyKey() })}>
                    Restore
                  </LoadingButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {query.hasNextPage && (
        <button type="button" className="min-h-11 text-sm font-medium text-indigo-600" onClick={() => query.fetchNextPage()}>
          Show older
        </button>
      )}
      <PersonalExpenseSheet expense={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function PersonalExpenseSheet({ expense, onClose }) {
  const open = Boolean(expense);
  const isEdit = Boolean(expense && expense.id);
  const [form, setForm] = useState(null);
  const [error, setError] = useState(null);
  const action = usePersonalExpenseAction({ onDone: onClose });
  useEffect(() => {
    if (!open) return;
    setForm({
      description: (expense && expense.description) || "",
      amount: expense && expense.amountMinor ? minorToInput(expense.amountMinor, "INR") : "",
      category: (expense && expense.category) || "other",
      expenseDate: (expense && expense.expenseDate) || new Date().toISOString().slice(0, 10),
      notes: (expense && expense.notes) || "",
    });
    setError(null);
  }, [open, expense]);
  const parsed = form ? parseMoney(form.amount, "INR") : { ok: false };
  const body = form && parsed.ok && form.description.trim() ? { description: form.description.trim(), amountMinor: parsed.value, category: form.category, expenseDate: form.expenseDate, notes: form.notes.trim(), currency: "INR" } : null;
  const bodyText = body ? JSON.stringify(body) : null;
  const key = useMemo(() => (bodyText ? newIdempotencyKey() : null), [bodyText]);
  const deleteKey = useMemo(() => (open ? newIdempotencyKey() : null), [open]);
  if (!form) return null;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const onError = (err) => setError(errorCode(err) === "EXPENSE_CONFLICT" ? "This expense changed elsewhere. Close and reopen it." : errorMessage(err));
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="mx-auto max-h-[94vh] w-full max-w-lg overflow-y-auto rounded-t-2xl sm:bottom-4 sm:rounded-2xl">
        <SheetHeader>
          <SheetTitle>{isEdit ? "Edit personal expense" : "Add personal expense"}</SheetTitle>
          <SheetDescription>Only you can see this. It never affects a balance.</SheetDescription>
        </SheetHeader>
        <form
          className="space-y-3 px-4 pb-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (!body) return;
            action.mutate(isEdit ? { action: "update", id: expense.id, body: { ...body, version: expense.version }, idempotencyKey: key, quiet: true } : { action: "create", body, idempotencyKey: key, quiet: true }, { onError });
          }}
        >
          <div>
            <Label htmlFor="pe-desc">Description</Label>
            <Input id="pe-desc" maxLength={120} value={form.description} onChange={set("description")} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="pe-amount">Amount (INR)</Label>
              <Input id="pe-amount" inputMode="decimal" value={form.amount} onChange={set("amount")} aria-invalid={Boolean(form.amount) && !parsed.ok} />
            </div>
            <div>
              <Label htmlFor="pe-date">Date</Label>
              <Input id="pe-date" type="date" value={form.expenseDate} onChange={set("expenseDate")} />
            </div>
          </div>
          {form.amount && !parsed.ok && <p className="text-xs text-red-600">{parsed.message}</p>}
          <div>
            <Label htmlFor="pe-cat">Category</Label>
            <select id="pe-cat" className={field} value={form.category} onChange={set("category")}>
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.icon} {c.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="pe-notes">Notes (optional)</Label>
            <Input id="pe-notes" maxLength={1000} value={form.notes} onChange={set("notes")} />
          </div>
          {error && (
            <p className="text-sm text-red-600" role="alert">
              {error}
            </p>
          )}
          <LoadingButton type="submit" className="min-h-11 w-full" loading={action.isPending} disabled={!body}>
            {isEdit ? "Save" : "Add expense"}
          </LoadingButton>
          {isEdit && (
            <LoadingButton
              type="button"
              variant="secondary"
              className="min-h-11 w-full text-red-600"
              onClick={() => action.mutate({ action: "delete", id: expense.id, version: expense.version, idempotencyKey: deleteKey, quiet: true }, { onError })}
            >
              Delete
            </LoadingButton>
          )}
        </form>
      </SheetContent>
    </Sheet>
  );
}

export default SplitPersonalPage;
