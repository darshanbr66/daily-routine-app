import { useMemo, useRef, useState } from "react";
import dayjs from "dayjs";
import { FaCamera, FaEdit, FaTimes, FaTrash, FaUndo } from "react-icons/fa";
import { toast } from "sonner";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import LoadingButton from "@/components/common/LoadingButton";

import ConfirmActionDialog from "./ConfirmActionDialog";
import { useDeleteExpense, useReceiptUrl, useRemoveReceipt, useRestoreExpense, useRevisions, useUploadReceipt } from "../hooks/useSplitExpenses";
import { categoryOf, SPLIT_METHODS } from "../lib/expenseForm";
import { formatMoney } from "../lib/money";
import { newIdempotencyKey } from "../lib/idempotency";
import { ACCEPT, MAX_RECEIPT_BYTES, prepareReceipt } from "../lib/receiptImage";
import { areReceiptUploadsEnabled } from "../lib/flags";
import { HIDDEN_AMOUNT_TEXT, HIDDEN_RECEIPTS_TEXT, showFigures } from "../lib/balances";
import { createdByText } from "../lib/permissions";
import { disputeText, reasonError } from "../lib/settlementView";
import { useExpenseFlag } from "../hooks/useSplitSettlements";

const ACTIONS = { created: "Added", updated: "Edited", deleted: "Deleted", restored: "Restored" };
const MAX_RECEIPTS = 5;

/**
 * One expense: amounts as stored, receipts, permanent history and the
 * actions the server allows (permissions come from the expense view).
 * Every active member may edit, delete or restore any expense; the
 * history names who made each change.
 *
 * While the group's figures are hidden (locked or unverified — R7, §9.4)
 * the sheet shows description, category, date, payer and participant
 * names and item labels only; receipts are neither shown nor fetched and
 * money actions are not offered.
 */
function ExpenseDetailSheet({ open, onOpenChange, group, expense, onEdit, financialsVisible = false }) {
  const [confirm, setConfirm] = useState(null); // "delete" | "restore" | "flag" | "resolve-flag" | { receipt }
  const [flagText, setFlagText] = useState("");
  const flag = useExpenseFlag();
  const revisions = useRevisions(group.id, expense && expense.id, { enabled: open && Boolean(expense) });
  const del = useDeleteExpense();
  const restore = useRestoreExpense();
  const upload = useUploadReceipt();
  const removeReceipt = useRemoveReceipt();
  const fileInput = useRef(null);
  const [uploadKey, setUploadKey] = useState(() => newIdempotencyKey());

  const nameOf = useMemo(() => {
    const names = new Map(group.members.map((m) => [m.id, m.isMe ? "You" : m.displayName]));
    return (id) => names.get(id) || "Former member";
  }, [group.members]);

  if (!expense) return null;
  const { currency } = expense;
  const deleted = expense.status === "deleted";
  const perms = expense.permissions || {};
  const method = SPLIT_METHODS.find((m) => m.value === expense.splitMethod);
  const figures = financialsVisible && showFigures({ item: expense });
  const itemized = figures && expense.details && Array.isArray(expense.details.members) ? expense.details : null;
  const itemLabels =
    !figures && expense.splitMethod === "itemized" && expense.splitInput && Array.isArray(expense.splitInput.items)
      ? expense.splitInput.items.map((item) => item.label).filter(Boolean)
      : [];
  const receiptCount = Array.isArray(expense.receipts) && expense.receipts.length > 0 ? expense.receipts.length : expense.receiptCount || 0;

  const onPick = async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    let prepared;
    try {
      prepared = await prepareReceipt(file);
    } catch (error) {
      toast.error(error.message);
      return;
    }
    if (prepared.size > MAX_RECEIPT_BYTES) {
      toast.error("Receipts can be at most 5 MB.");
      return;
    }
    // one key per picked file; a retry of this upload reuses it (CC-12)
    const key = uploadKey;
    upload.mutate(
      { groupId: group.id, expenseId: expense.id, file: prepared, idempotencyKey: key },
      { onSettled: (_, error) => !error && setUploadKey(newIdempotencyKey()) }
    );
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto max-h-[94vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl sm:bottom-4 sm:rounded-2xl">
        <SheetHeader>
          <SheetTitle className={deleted ? "line-through opacity-70" : ""}>
            {categoryOf(expense.category).icon} {expense.description}
          </SheetTitle>
          <SheetDescription>
            {figures ? formatMoney(expense.amountMinor, currency) : HIDDEN_AMOUNT_TEXT} · {dayjs(expense.expenseDate).format("D MMM YYYY")} · split {method ? method.label.toLowerCase() : expense.splitMethod}
            {deleted && " · Deleted"}
            {createdByText(group, expense) && <span className="block">{createdByText(group, expense)}</span>}
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-5 px-4 pb-6">
          {/* Dispute flag (§11.6.3): no financial effect; shown even while figures are hidden */}
          {disputeText(expense.dispute, group) && (
            <p className={`rounded-xl p-3 text-sm ${expense.dispute.flagged ? "bg-amber-50 text-amber-900" : "bg-slate-50 text-slate-600"}`}>{disputeText(expense.dispute, group).text}</p>
          )}
          {(perms.canFlag || perms.canResolveFlag) && group.access === "active" && (
            <button
              type="button"
              className="min-h-11 text-sm font-medium text-indigo-600 underline"
              onClick={() => {
                setFlagText("");
                setConfirm(perms.canResolveFlag ? "resolve-flag" : "flag");
              }}
            >
              {perms.canResolveFlag ? "Resolve flag" : "Flag a problem"}
            </button>
          )}
          {figures && (perms.canEdit || deleted) && group.access === "active" && (
            <div className="flex flex-wrap gap-2">
              {!deleted && perms.canEdit && (
                <LoadingButton variant="secondary" className="min-h-11" onClick={() => onEdit(expense)}>
                  <FaEdit aria-hidden="true" /> Edit
                </LoadingButton>
              )}
              {!deleted && perms.canEdit && (
                <LoadingButton variant="secondary" className="min-h-11 text-red-600" onClick={() => setConfirm("delete")}>
                  <FaTrash aria-hidden="true" /> Delete
                </LoadingButton>
              )}
              {deleted && perms.canEdit && (
                <LoadingButton variant="secondary" className="min-h-11" onClick={() => setConfirm("restore")}>
                  <FaUndo aria-hidden="true" /> Restore
                </LoadingButton>
              )}
            </div>
          )}

          <Section title="Paid by">
            {expense.payers.map((p) => (
              <Line key={p.memberId} name={nameOf(p.memberId)} value={figures ? formatMoney(p.paidMinor, currency) : null} />
            ))}
          </Section>

          {!figures && (
            <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs italic text-slate-500" role="note">
              {HIDDEN_AMOUNT_TEXT}
            </p>
          )}

          {itemLabels.length > 0 && (
            <Section title="Items">
              {itemLabels.map((label, i) => (
                <Line key={`${label}-${i}`} name={label} value={null} />
              ))}
            </Section>
          )}

          <Section title={itemized ? "Items · Tax, tip & discount · Share" : "Split"}>
            {!figures
              ? expense.shares.map((s) => <Line key={s.memberId} name={nameOf(s.memberId)} value={null} />)
              : itemized
              ? itemized.members.map((m) => (
                  <Line
                    key={m.memberId}
                    name={nameOf(m.memberId)}
                    value={`${formatMoney(m.subtotalMinor, currency)} · ${m.adjustmentMinor < 0 ? "−" : "+"} ${formatMoney(m.adjustmentMinor < 0 ? -m.adjustmentMinor : m.adjustmentMinor, currency)} · ${formatMoney(m.shareMinor, currency)}`}
                  />
                ))
              : expense.shares.map((s) => <Line key={s.memberId} name={nameOf(s.memberId)} value={formatMoney(s.shareMinor, currency)} />)}
          </Section>

          {expense.notes && (
            <Section title="Notes">
              <p className="whitespace-pre-wrap text-sm text-slate-700">{expense.notes}</p>
            </Section>
          )}

          {!figures && receiptCount > 0 && (
            <Section title="Receipts">
              <p className="text-sm italic text-slate-500">{HIDDEN_RECEIPTS_TEXT}</p>
            </Section>
          )}

          {figures && (expense.receipts.length > 0 || areReceiptUploadsEnabled()) && (
          <Section title={`Receipts (${expense.receipts.length}/${MAX_RECEIPTS})`}>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
              {expense.receipts.map((r) => (
                <ReceiptThumb
                  key={r.id}
                  groupId={group.id}
                  expenseId={expense.id}
                  receipt={r}
                  enabled={figures}
                  canRemove={!deleted && group.access === "active" && group.status === "active" && (Boolean(perms.canRemoveReceipts) || r.uploadedByMember === group.me?.memberId)}
                  onRemove={() => setConfirm({ receipt: r })}
                />
              ))}
            </div>
            {areReceiptUploadsEnabled() && perms.canAddReceipt && expense.receipts.length < MAX_RECEIPTS && (
              <>
                <input ref={fileInput} type="file" accept={ACCEPT} className="hidden" onChange={onPick} />
                <LoadingButton variant="secondary" className="mt-2 min-h-11" loading={upload.isPending} onClick={() => fileInput.current && fileInput.current.click()}>
                  <FaCamera aria-hidden="true" /> Add receipt photo
                </LoadingButton>
                <p className="mt-1 text-xs text-slate-500">JPEG, PNG or WebP, up to 5 MB. Location and camera details are removed.</p>
              </>
            )}
          </Section>
          )}

          <Section title="History">
            {revisions.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
            {revisions.data && (
              <ol className="space-y-2">
                {[...revisions.data].reverse().map((rev) => (
                  <li key={rev.version} className="rounded-xl bg-slate-50 px-3 py-2 text-sm">
                    <span className="font-medium text-slate-900">{ACTIONS[rev.action] || rev.action}</span> by {rev.actorMember ? nameOf(rev.actorMember) : "someone"}
 · {dayjs(rev.createdAt).format("D MMM YYYY, HH:mm")}
                    <span className="block text-xs text-slate-500">
                      {rev.snapshot.description}
                      {figures && showFigures({ item: rev }) ? ` · ${formatMoney(rev.snapshot.amountMinor, rev.snapshot.currency)}` : ""}
                      {rev.reason && ` · “${rev.reason}”`}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </Section>
        </div>

        <ConfirmActionDialog
          open={confirm === "delete"}
          onOpenChange={(o) => !o && setConfirm(null)}
          title="Delete this expense?"
          description="Balances are updated right away. The expense stays in the history and can be restored."
          confirmLabel="Delete"
          pending={del.isPending}
          onConfirm={(idempotencyKey) =>
            del.mutate({ groupId: group.id, expenseId: expense.id, version: expense.version, idempotencyKey }, { onSuccess: () => setConfirm(null) })
          }
        />
        <ConfirmActionDialog
          open={confirm === "restore"}
          onOpenChange={(o) => !o && setConfirm(null)}
          title="Restore this expense?"
          description="It counts towards balances again, exactly as it was."
          confirmLabel="Restore"
          variant="primary"
          pending={restore.isPending}
          onConfirm={(idempotencyKey) =>
            restore.mutate({ groupId: group.id, expenseId: expense.id, version: expense.version, idempotencyKey }, { onSuccess: () => setConfirm(null) })
          }
        />
        <ConfirmActionDialog
          open={confirm === "flag" || confirm === "resolve-flag"}
          onOpenChange={(o) => !o && setConfirm(null)}
          title={confirm === "flag" ? "Flag a problem with this expense?" : "Resolve this flag?"}
          description={
            confirm === "flag"
              ? "Everyone in the group sees the flag. It changes no balance. Anyone can fix the expense or resolve the flag."
              : "Say what was checked or changed. This will be recorded in the group history."
          }
          confirmLabel={confirm === "flag" ? "Flag" : "Resolve"}
          variant="primary"
          pending={flag.isPending}
          onConfirm={() => {
            if (reasonError(flagText)) return;
            const text = flagText.trim();
            flag.mutate(
              confirm === "flag" ? { groupId: group.id, expenseId: expense.id, reason: text } : { groupId: group.id, expenseId: expense.id, note: text, resolve: true },
              { onSuccess: () => setConfirm(null) }
            );
          }}
        >
          <label className="block text-sm font-medium" htmlFor="split-flag-text">
            {confirm === "flag" ? "What looks wrong?" : "Note"}
          </label>
          <textarea
            id="split-flag-text"
            className="min-h-20 w-full rounded-lg border border-slate-200 p-2 text-sm"
            maxLength={300}
            value={flagText}
            onChange={(e) => setFlagText(e.target.value)}
          />
          {flagText && reasonError(flagText) && <p className="text-xs text-red-600">{reasonError(flagText)}</p>}
        </ConfirmActionDialog>
        <ConfirmActionDialog
          open={Boolean(confirm && confirm.receipt)}
          onOpenChange={(o) => !o && setConfirm(null)}
          title="Remove this receipt?"
          description="The photo is deleted for everyone."
          confirmLabel="Remove"
          pending={removeReceipt.isPending}
          onConfirm={(idempotencyKey) =>
            removeReceipt.mutate(
              { groupId: group.id, expenseId: expense.id, fileId: confirm.receipt.id, idempotencyKey },
              { onSuccess: () => setConfirm(null) }
            )
          }
        />
      </SheetContent>
    </Sheet>
  );
}

function ReceiptThumb({ groupId, expenseId, receipt, canRemove, onRemove, enabled }) {
  const { url, isError } = useReceiptUrl(groupId, expenseId, receipt.id, { enabled });
  return (
    <div className="relative aspect-square overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
      {url ? (
        <a href={url} target="_blank" rel="noreferrer noopener">
          <img src={url} alt="Receipt" className="h-full w-full object-cover" />
        </a>
      ) : (
        <span className="flex h-full items-center justify-center text-xs text-slate-500">{isError ? "Unavailable" : "Loading…"}</span>
      )}
      {canRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="absolute right-1 top-1 flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-red-600 shadow"
          aria-label="Remove receipt"
        >
          <FaTimes aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function Section({ title, children }) {
  return (
    <section className="space-y-1">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
      {children}
    </section>
  );
}

function Line({ name, value }) {
  return (
    <div className="flex justify-between gap-3 py-0.5 text-sm">
      <span className="truncate text-slate-700">{name}</span>
      {value !== null && <span className="font-medium tabular-nums text-slate-900">{value}</span>}
    </div>
  );
}

export default ExpenseDetailSheet;
