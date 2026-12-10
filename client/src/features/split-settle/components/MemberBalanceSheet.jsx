import { useEffect, useRef } from "react";
import dayjs from "dayjs";
import { FaArrowRight } from "react-icons/fa";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";

import { useMemberBalance } from "../hooks/useSplitBalances";
import { useFinancialsHidden } from "../hooks/useSplitFinancials";
import { errorMessage } from "../lib/errors";
import { historyRow, memberSentence, nameIndex, responseVerified, transferRow } from "../lib/balanceView";
import { VERIFYING_TEXT } from "../lib/balances";

const TONE_TEXT = { owed: "text-emerald-700", owe: "text-amber-700", settled: "text-slate-500", verifying: "text-slate-500 italic", hidden: "text-slate-400" };

/**
 * Member balance sheet (phase-4 plan §9.3): the balance sentence, that
 * member's pairwise rows, and their ledger history with a running balance
 * (infinite scroll, 20 per page). Former members carry a badge. Figures
 * only while EVERY loaded page is verified and the group isn't hidden on
 * the client (§9.4).
 */
function MemberBalanceSheet({ open, onOpenChange, group, memberId, onWaive }) {
  const query = useMemberBalance(group.id, memberId, { enabled: open });
  const hidden = useFinancialsHidden(group.id);
  const sentinel = useRef(null);
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = query;

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasNextPage || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) fetchNextPage();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, open]);

  const pages = (query.data && query.data.pages) || [];
  const first = pages[0];
  const verified = !hidden && pages.length > 0 && pages.every(responseVerified);
  const response = first ? (verified ? first : { ...first, balanceStatus: "locked" }) : null;
  const name = nameIndex(group);
  const member = group.members.find((m) => String(m.id) === String(memberId));
  const isMe = group.me && String(group.me.memberId) === String(memberId);
  const title = isMe ? "Your balance" : member ? member.displayName : "Member";
  const balance = response && verified && Number.isSafeInteger(response.member.balanceMinor) ? response.member.balanceMinor : null;
  const sentence = memberSentence(balance, group.currency, { you: isMe });
  const former = response ? response.member.status !== "active" : member && member.status !== "active";
  const items = pages.flatMap((p) => (p.history && p.history.items) || []);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto max-h-[94vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl sm:bottom-4 sm:rounded-2xl">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            {title}
            {former && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-600">left the group</span>}
          </SheetTitle>
          <SheetDescription className={`text-base font-semibold tabular-nums ${TONE_TEXT[sentence.tone]}`}>
            {isMe || sentence.tone === "verifying" ? sentence.text : `${title} ${sentence.text}`}
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-5 px-4 pb-6">
          {query.isLoading && <Skeleton className="h-40 w-full rounded-2xl" />}

          {/* Waivers (F4): this member owes → you may forgive; this member is owed → you may ask them to forgive */}
          {onWaive && verified && !isMe && !former && group.access === "active" && group.status === "active" && balance !== null && balance !== 0 && group.me && (
            <button
              type="button"
              onClick={() => onWaive(balance < 0 ? { fromMemberId: memberId, toMemberId: group.me.memberId, amountMinor: null } : { fromMemberId: group.me.memberId, toMemberId: memberId, amountMinor: null })}
              className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-indigo-600 hover:bg-indigo-50"
            >
              {balance < 0 ? "Forgive debt" : "Ask to forgive"}
            </button>
          )}
          {query.isError && <p className="text-sm text-slate-700">{errorMessage(query.error, "Couldn't load this balance.")}</p>}

          {response && (
            <section aria-labelledby="split-member-pairs">
              <h3 id="split-member-pairs" className="text-sm font-semibold text-slate-900">
                Between {isMe ? "you" : title} and others
              </h3>
              <p className="text-xs text-slate-500">How the recorded expenses net out per pair. Not separate debts or payments.</p>
              {!verified ? (
                <p className="mt-2 text-sm italic text-slate-500">{VERIFYING_TEXT}</p>
              ) : response.pairwiseBreakdown.length === 0 ? (
                <p className="mt-2 text-sm text-slate-600">Nothing between {isMe ? "you" : title} and anyone else.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {response.pairwiseBreakdown.map((item) => {
                    const row = transferRow(item, response, group);
                    return (
                      <li key={row.key} className="flex min-h-11 items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm" aria-label={row.aria}>
                        <span className="min-w-0 truncate">{row.from}</span>
                        <FaArrowRight className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">
                          {row.to}
                          {row.formerTag && <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-xs text-slate-600">left the group</span>}
                        </span>
                        <span className="shrink-0 font-semibold tabular-nums">{row.amount}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          {response && (
            <section aria-labelledby="split-member-history">
              <h3 id="split-member-history" className="text-sm font-semibold text-slate-900">
                History
              </h3>
              {items.length === 0 ? (
                <p className="mt-2 text-sm text-slate-600">No recorded expenses involve {isMe ? "you" : name(memberId, { you: false })} yet.</p>
              ) : (
                <ol className="mt-2 divide-y divide-slate-100">
                  {items.map((item) => {
                    const row = historyRow(item, response);
                    return (
                      <li key={row.key} className="flex items-start gap-3 py-2 text-sm">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-slate-800">{row.title}</p>
                          <p className="text-xs text-slate-500">
                            {row.kindText} · {dayjs(row.createdAt).format("D MMM YYYY")}
                          </p>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <p className={TONE_TEXT[row.deltaTone]}>{row.deltaText ?? "Amount hidden"}</p>
                          {row.runningText && <p className="text-xs text-slate-500">Balance {row.runningText}</p>}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
              {hasNextPage && (
                <div ref={sentinel} className="pt-2 text-center">
                  <button type="button" className="min-h-11 text-sm font-semibold text-indigo-600" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>
                    {isFetchingNextPage ? "Loading…" : "Show older entries"}
                  </button>
                </div>
              )}
            </section>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default MemberBalanceSheet;
