import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { financialState } from "../api/financialState";
import { hasFigures, purgeAction, scrubFigures, scrubGroupCard } from "../lib/balances";

/**
 * Removes every cached figure of a group that became locked or
 * unverified (phase-4 plan §9.4; R7, S6): balances, member details,
 * expense lists, expense details, revisions, previews and receipt bytes.
 * Queries on screen get a figure-free copy at once (no loading flash) and
 * refetch the redacted version; receipt bytes on screen are reset (the
 * object URL is revoked); queries not on screen are dropped. A groups list keeps its
 * other cards and loses only this group's figures.
 *
 * Only queries that still HOLD figures are touched, so the refetch of a
 * redacted response (which declares the group hidden again) is a no-op:
 * no refetch loop.
 */
export const purgeGroupFinancials = (queryClient, groupId) => {
  const queries = queryClient.getQueryCache().findAll({ queryKey: ["split"] });
  for (const query of queries) {
    const action = purgeAction(query.queryKey, groupId);
    if (action === "keep" || !hasFigures(query.state.data)) continue;
    if (action === "scrub-card") {
      queryClient.setQueryData(query.queryKey, (cards) => scrubGroupCard(cards, groupId));
      continue;
    }
    const data = query.state.data;
    const plain = data !== null && typeof data === "object" && (Array.isArray(data) || Object.getPrototypeOf(data) === Object.prototype);
    if (query.getObserversCount() > 0 && plain) {
      // on screen: swap in a figure-free copy at once (no loading flash), then refetch the redacted view
      queryClient.setQueryData(query.queryKey, scrubFigures(data));
      queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
    } else if (query.getObserversCount() > 0) {
      queryClient.resetQueries({ queryKey: query.queryKey, exact: true }); // receipt bytes: gone, URL revoked
    } else {
      queryClient.removeQueries({ queryKey: query.queryKey, exact: true });
    }
  }
};

/**
 * Mount once per Split & Settle page: purges on every "hidden" signal and,
 * on mount, for groups hidden while no page was listening.
 */
export const useFinancialGuard = () => {
  const queryClient = useQueryClient();
  useEffect(() => {
    for (const groupId of financialState.hiddenGroups()) purgeGroupFinancials(queryClient, groupId);
    return financialState.subscribe((event) => {
      if (event.type === "hidden") purgeGroupFinancials(queryClient, event.groupId);
    });
  }, [queryClient]);
};

/** True while the group's figures must not be shown (re-renders on change). */
export const useFinancialsHidden = (groupId) => {
  const subscribe = useCallback((onChange) => financialState.subscribe(onChange), []);
  return useSyncExternalStore(subscribe, () => financialState.isHidden(groupId));
};
