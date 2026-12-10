import { useState } from "react";
import { FaArrowDown, FaArrowRight, FaArrowUp, FaCheck, FaChevronRight } from "react-icons/fa";

import { Skeleton } from "@/components/ui/skeleton";

import DivergingBar from "./charts/DivergingBar";
import { ConfirmerBanner, SettlementsList } from "./SettlementsSection";
import { useBalances } from "../hooks/useSplitBalances";
import { useFinancialsHidden } from "../hooks/useSplitFinancials";
import { errorMessage } from "../lib/errors";
import {
  barPermille,
  memberSentence,
  PAIRWISE_EXPLANATION,
  positionText,
  reconciliationChip,
  responseVerified,
  standingRows,
  STANDINGS_LABEL,
  SUGGESTED_SUBTITLE,
  SUGGESTED_TITLE,
  transferRow,
} from "../lib/balanceView";
import { VERIFYING_TEXT } from "../lib/balances";

const TONE_TEXT = { owed: "text-emerald-700", owe: "text-amber-700", settled: "text-slate-500", verifying: "text-slate-500 italic" };
const TONE_CARD = { owed: "bg-emerald-50 border-emerald-200", owe: "bg-amber-50 border-amber-200", settled: "bg-white border-slate-200", verifying: "bg-white border-slate-200" };
const TONE_ICON = { owed: FaArrowDown, owe: FaArrowUp, settled: FaCheck, verifying: null };
const CHIP = { verified: "bg-emerald-50 text-emerald-700", checking: "bg-slate-100 text-slate-600", review: "bg-amber-50 text-amber-800" };

/**
 * Balances tab (phase-4 plan §9.2): your position, where everyone stands,
 * suggested payments, the pairwise breakdown behind a toggle, and the
 * recorded-payments placeholder. Figures only from a verified response
 * the client has not seen hidden since (§9.4). Tapping a member opens
 * their balance sheet.
 */
function BalancesTab({ group, onOpenMember, onSettle, onOpenSettlement }) {
  const { data, isLoading, isError, error, refetch } = useBalances(group.id);
  const hidden = useFinancialsHidden(group.id);
  const [pairwise, setPairwise] = useState(null); // null = follow the server's defaultView

  if (isLoading) {
    return (
      <div className="space-y-3" aria-busy="true">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <Skeleton className="h-48 w-full rounded-2xl" />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-700">{errorMessage(error, "Couldn't load balances.")}</p>
        <button type="button" className="mt-3 min-h-11 font-semibold text-indigo-600 underline" onClick={() => refetch()}>
          Try again
        </button>
      </div>
    );
  }

  // a response the client has seen hidden since it arrived must not show figures either
  const response = hidden ? { ...data, balanceStatus: "locked" } : data;
  const verified = responseVerified(response);
  const rows = standingRows(response, group);
  const meRow = [...rows.active, ...rows.former].find((r) => r.isMe);
  const position = positionText(meRow ? meRow.balanceMinor : null, data.currency);
  const chip = reconciliationChip(response);
  const PositionIcon = TONE_ICON[position.tone];
  const showPairwise = pairwise === null ? data.defaultView === "pairwise" : pairwise;
  const all = [...rows.active, ...rows.former];

  const canSettle = group.access === "active" && group.status === "active" && Boolean(group.me && group.me.memberId) && verified;

  return (
    <div className="space-y-4">
      {/* 0. Waiting for you to confirm (Phase 5) */}
      <ConfirmerBanner group={group} balances={response} verified={verified} onOpen={onOpenSettlement} />

      {/* 1. Your position */}
      {meRow && (
        <section className={`rounded-2xl border p-4 ${TONE_CARD[position.tone]}`} aria-labelledby="split-position-heading">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="split-position-heading" className="text-sm font-medium text-slate-600">
              Your position
            </h3>
            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${CHIP[chip.tone]}`}>{chip.label}</span>
          </div>
          <p className={`mt-2 flex items-center gap-2 text-2xl font-bold tabular-nums ${TONE_TEXT[position.tone]}`} aria-live="polite">
            {PositionIcon && <PositionIcon className="h-5 w-5 shrink-0" aria-hidden="true" />}
            {position.text}
          </p>
          {canSettle && (
            <button type="button" onClick={() => onSettle(null, "payment")} className="mt-3 min-h-11 rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700">
              Settle up
            </button>
          )}
        </section>
      )}

      {/* 2. Where everyone stands */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-labelledby="split-standings-heading">
        <h3 id="split-standings-heading" className="font-semibold text-slate-900">
          Where everyone stands
        </h3>
        <p className="text-xs text-slate-500">{verified ? STANDINGS_LABEL : VERIFYING_TEXT}</p>
        <ul className="mt-3 divide-y divide-slate-100">
          {rows.active.map((row) => (
            <StandingRow key={row.memberId} row={row} rows={all} currency={data.currency} onOpen={onOpenMember} />
          ))}
        </ul>
        {rows.former.length > 0 && (
          <details className="mt-2 rounded-xl bg-slate-50 px-3">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-slate-600">
              Former members ({rows.former.length})
            </summary>
            <ul className="divide-y divide-slate-100 pb-2">
              {rows.former.map((row) => (
                <StandingRow key={row.memberId} row={row} rows={all} currency={data.currency} onOpen={onOpenMember} former />
              ))}
            </ul>
          </details>
        )}
      </section>

      {/* 3. Suggested payments / 4. Pairwise breakdown */}
      <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-4" aria-labelledby="split-plan-heading">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 id="split-plan-heading" className="font-semibold text-slate-900">
              {showPairwise ? "Pairwise balance breakdown" : SUGGESTED_TITLE}
            </h3>
            <p className="text-xs text-slate-500">{showPairwise ? PAIRWISE_EXPLANATION : SUGGESTED_SUBTITLE}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={showPairwise}
            onClick={() => setPairwise(!showPairwise)}
            className="min-h-11 shrink-0 rounded-xl px-3 text-sm font-medium text-indigo-600 hover:bg-indigo-50"
          >
            {showPairwise ? "Show suggested payments" : "Show pairwise breakdown"}
          </button>
        </div>
        <TransferList
          items={showPairwise ? data.pairwiseBreakdown : data.suggestedPayments}
          response={response}
          group={group}
          verified={verified}
          onRecord={canSettle && !showPairwise ? (item) => onSettle(item, "payment") : null}
        />
      </section>

      {/* 5. Recorded payments */}
      <SettlementsList group={group} verified={verified} onOpen={onOpenSettlement} />
    </div>
  );
}

function StandingRow({ row, rows, currency, onOpen, former = false }) {
  const sentence = memberSentence(row.balanceMinor, currency, { you: row.isMe });
  const name = row.isMe ? "" : row.name;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(row.memberId)}
        className="flex min-h-14 w-full items-center gap-3 py-2 text-left hover:bg-slate-50"
        aria-label={`${row.isMe ? "" : `${row.name} `}${sentence.text}${former ? ", left the group" : ""}. Open details`}
      >
        <div className="min-w-0 flex-1 space-y-1">
          <p className="truncate text-sm">
            {name && <span className="font-medium text-slate-900">{name} </span>}
            <span className={`tabular-nums ${TONE_TEXT[sentence.tone]}`}>{sentence.text}</span>
            {former && <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-xs text-slate-600">left the group</span>}
          </p>
          {row.balanceMinor !== null && <DivergingBar permille={barPermille(row.balanceMinor, rows)} direction={sentence.tone} />}
        </div>
        <FaChevronRight className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
      </button>
    </li>
  );
}

function TransferList({ items, response, group, verified, onRecord }) {
  const me = group.me && String(group.me.memberId);
  if (!verified) return <p className="mt-3 text-sm italic text-slate-500">{VERIFYING_TEXT}</p>;
  if (!items || items.length === 0) return <p className="mt-3 text-sm text-slate-600">Everyone is settled up. Nothing to pay.</p>;
  return (
    <ul className="mt-3 space-y-2">
      {items.map((item) => {
        const row = transferRow(item, response, group);
        return (
          <li key={row.key} className="flex min-h-11 items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm" aria-label={row.aria}>
            <span className="min-w-0 truncate font-medium text-slate-800">{row.from}</span>
            <FaArrowRight className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-medium text-slate-800">
              {row.to}
              {row.formerTag && <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-xs font-normal text-slate-600">left the group</span>}
            </span>
            <span className="shrink-0 font-semibold tabular-nums text-slate-900">{row.amount}</span>
            {onRecord && (String(item.fromMemberId) === me || String(item.toMemberId) === me) && (
              <button type="button" onClick={() => onRecord(item)} className="min-h-11 shrink-0 rounded-lg px-2 text-sm font-semibold text-indigo-600 hover:bg-indigo-50">
                Record
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default BalancesTab;
