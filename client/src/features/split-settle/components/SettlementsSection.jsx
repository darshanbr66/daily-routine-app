import { FaChevronRight } from "react-icons/fa";

import LoadingButton from "@/components/common/LoadingButton";

import { useSettlementAction, useSettlements } from "../hooks/useSplitSettlements";
import { confirmerPrompts, settlementRow } from "../lib/settlementView";

const CHIP = { pending: "bg-slate-100 text-slate-700", confirmed: "bg-emerald-50 text-emerald-700", closed: "bg-slate-100 text-slate-500" };

/**
 * Confirmer banner (§3.5a): "Ravi says he paid you ₹400 — did you receive
 * it?" with Yes / No. "No" opens the detail sheet, which asks for a reason.
 * Built from the verified balances response only.
 */
export function ConfirmerBanner({ group, balances, verified, onOpen }) {
  const action = useSettlementAction();
  const prompts = confirmerPrompts(balances && balances.pendingSettlements, group, group.me && group.me.memberId, { currency: group.currency, verified });
  if (prompts.length === 0) return null;
  return (
    <section className="space-y-2" aria-label="Waiting for you to confirm">
      {prompts.map((p) => (
        <div key={p.id} className="rounded-2xl border border-indigo-200 bg-indigo-50 p-4">
          <p className="text-sm font-medium text-indigo-950">{p.text}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <LoadingButton
              className="min-h-11"
              loading={action.isPending && action.variables && action.variables.settlementId === p.id}
              onClick={() => action.mutate({ groupId: group.id, settlementId: p.id, action: "confirm", body: {}, idempotencyKey: `confirm-${p.id}-${group.id}`.slice(0, 64) })}
            >
              {p.yes}
            </LoadingButton>
            <LoadingButton variant="secondary" className="min-h-11" onClick={() => onOpen(p.id)}>
              No
            </LoadingButton>
          </div>
        </div>
      ))}
    </section>
  );
}

/** Recorded payments (§3.4 item 5, Phase 5): newest first, pending visible to everyone. */
export function SettlementsList({ group, verified, onOpen }) {
  const query = useSettlements(group.id);
  const items = ((query.data && query.data.pages) || []).flatMap((p) => p.items || []);
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-labelledby="split-settlements-heading">
      <h3 id="split-settlements-heading" className="font-semibold text-slate-900">
        Recorded payments
      </h3>
      <p className="text-xs text-slate-500">Balances change only when a payment is confirmed.</p>
      {items.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">{query.isLoading ? "Loading…" : "No payments recorded yet."}</p>
      ) : (
        <ul className="mt-2 divide-y divide-slate-100">
          {items.map((s) => {
            const row = settlementRow(verified ? s : { ...s, amountMinor: null, financialsHidden: true }, group);
            return (
              <li key={row.key}>
                <button type="button" onClick={() => onOpen(s.id)} className="flex min-h-14 w-full items-center gap-3 py-2 text-left hover:bg-slate-50" aria-label={`${row.aria}. Open details`}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-900">{row.headline}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs">
                      <span className={`rounded-full px-2 py-0.5 font-semibold ${CHIP[row.chip.tone]}`}>{row.chip.text}</span>
                      {row.chip.since && <span className="text-slate-500">{row.chip.since}</span>}
                    </p>
                  </div>
                  {row.amount && <span className={`shrink-0 text-sm font-semibold tabular-nums ${row.struck ? "text-slate-400 line-through" : "text-slate-900"}`}>{row.amount}</span>}
                  <FaChevronRight className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {query.hasNextPage && (
        <button type="button" className="mt-2 min-h-11 text-sm font-medium text-indigo-600" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>
          Show older payments
        </button>
      )}
    </section>
  );
}
