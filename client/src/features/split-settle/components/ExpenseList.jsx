import { useState } from "react";
import dayjs from "dayjs";

import { Skeleton } from "@/components/ui/skeleton";

import { useExpenses } from "../hooks/useSplitExpenses";
import { categoryOf } from "../lib/expenseForm";
import { formatMoney } from "../lib/money";
import { errorMessage } from "../lib/errors";
import { HIDDEN_AMOUNT_TEXT, showFigures } from "../lib/balances";

/**
 * Expenses of a group, newest first, paginated by cursor (API §3.13a).
 * Each row shows the server's figures for the viewer — what they paid and
 * their share — never a client-computed net.
 *
 * Figures appear only when the group is visible (financialsVisible, from
 * the page) AND the row itself says its figures are not hidden (R7).
 */
function ExpenseList({ group, onOpen, financialsVisible = false }) {
  const [showDeleted, setShowDeleted] = useState(false);
  const query = useExpenses(group.id, { includeDeleted: showDeleted });
  const me = group.me ? group.me.memberId : null;
  const nameOf = (id) => {
    const member = group.members.find((m) => m.id === id);
    if (!member) return "Former member";
    return member.isMe || id === me ? "You" : member.displayName;
  };

  if (query.isLoading) {
    return (
      <div className="space-y-2" aria-busy="true">
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-16 w-full rounded-xl" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
        {errorMessage(query.error, "Couldn't load expenses.")}{" "}
        <button type="button" className="min-h-11 font-semibold text-indigo-600 underline" onClick={() => query.refetch()}>
          Try again
        </button>
      </div>
    );
  }

  const items = query.data.pages.flatMap((page) => page.items);

  return (
    <div className="space-y-2">
      <label className="flex min-h-11 items-center gap-2 text-sm text-slate-600">
        <input type="checkbox" className="h-5 w-5 accent-indigo-600" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} />
        Show deleted expenses
      </label>
      {items.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
          {group.access === "active" ? "No expenses yet. Add the first one." : "No expenses involving you."}
        </p>
      ) : (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {items.map((expense) => {
            const category = categoryOf(expense.category);
            const figures = financialsVisible && showFigures({ item: expense });
            const paid = expense.payers.find((p) => p.memberId === me);
            const share = expense.shares.find((s) => s.memberId === me);
            const payerText =
              expense.payers.length === 1 ? `${nameOf(expense.payers[0].memberId)} paid` : `${expense.payers.length} people paid`;
            const deleted = expense.status === "deleted";
            return (
              <li key={expense.id}>
                <button
                  type="button"
                  onClick={() => onOpen(expense)}
                  className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50"
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-lg" aria-hidden="true">
                    {category.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate font-medium text-slate-900 ${deleted ? "line-through opacity-60" : ""}`}>
                      {expense.description}
                    </span>
                    <span className="block text-xs text-slate-500">
                      {dayjs(expense.expenseDate).format("D MMM YYYY")} · {payerText}
                      {deleted && " · Deleted"}
                      {expense.dispute && expense.dispute.flagged && <span className="font-medium text-amber-700"> · Flagged</span>}
                    </span>
                  </span>
                  {figures ? (
                    <span className="text-right">
                      <span className="block font-semibold tabular-nums text-slate-900">{formatMoney(expense.amountMinor, expense.currency)}</span>
                      <span className="block text-xs text-slate-500">
                        {paid ? `You paid ${formatMoney(paid.paidMinor, expense.currency)}` : ""}
                        {paid && share ? " · " : ""}
                        {share ? `Your share ${formatMoney(share.shareMinor, expense.currency)}` : ""}
                        {!paid && !share ? "Not involved" : ""}
                      </span>
                    </span>
                  ) : (
                    <span className="max-w-32 text-right text-xs italic text-slate-500">{HIDDEN_AMOUNT_TEXT}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {query.hasNextPage && (
        <button
          type="button"
          className="min-h-11 w-full rounded-xl border border-slate-200 text-sm font-semibold text-indigo-600 hover:bg-slate-50"
          disabled={query.isFetchingNextPage}
          onClick={() => query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? "Loading…" : "Load more"}
        </button>
      )}
    </div>
  );
}

export default ExpenseList;
