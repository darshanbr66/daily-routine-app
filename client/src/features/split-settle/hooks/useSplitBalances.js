import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import * as splitApi from "../api/split.api";

/**
 * Phase 4 (§9.2, §9.3): verified balances and a member's ledger history.
 * Query keys match lib/balances.js `purgeAction` ("balances",
 * "member-balance"), so a lock or unverified response purges them.
 */
export const balanceKeys = {
  group: (groupId) => ["split", "balances", groupId],
  member: (groupId, memberId) => ["split", "member-balance", groupId, memberId],
};

const noRetryOn4xx = (failureCount, error) => {
  const status = error && error.response && error.response.status;
  if (status && status < 500) return false;
  return failureCount < 2;
};

export const useBalances = (groupId, { enabled = true } = {}) =>
  useQuery({
    queryKey: balanceKeys.group(groupId),
    queryFn: () => splitApi.getBalances({ groupId }),
    enabled: Boolean(groupId) && enabled,
    retry: noRetryOn4xx,
  });

export const useMemberBalance = (groupId, memberId, { enabled = true } = {}) =>
  useInfiniteQuery({
    queryKey: balanceKeys.member(groupId, memberId),
    queryFn: ({ pageParam }) => splitApi.getMemberBalance({ groupId, memberId, cursor: pageParam }),
    initialPageParam: null,
    getNextPageParam: (last) => (last && last.history && last.history.nextCursor) || undefined,
    enabled: Boolean(groupId && memberId) && enabled,
    retry: noRetryOn4xx,
  });

/** After any money or membership write: balances, member sheets and activity are stale. */
export const invalidateBalances = (queryClient, groupId) => {
  queryClient.invalidateQueries({ queryKey: balanceKeys.group(groupId) });
  queryClient.invalidateQueries({ queryKey: ["split", "member-balance", groupId] });
  // Phase 6: the activity feed and notifications change with every write
  queryClient.invalidateQueries({ queryKey: ["split", "activity", groupId] });
  queryClient.invalidateQueries({ queryKey: ["split", "pending-settlements"] });
};
