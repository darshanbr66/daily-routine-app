import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as splitApi from "../api/split.api";
import { errorMessage } from "../lib/errors";

/**
 * Phase 7: overall balances, home, dashboard card, analytics, personal
 * expenses. Cross-group figures come only from the server, which leaves
 * out every group whose balances are being checked (ADR-026).
 */
export const overviewKeys = {
  balances: ["split", "overall-balances"],
  person: (key) => ["split", "person-balance", key],
  home: ["split", "home"],
  summary: ["split", "dashboard-summary"],
  spending: (params) => ["split", "spending", JSON.stringify(params)],
  personal: (includeDeleted) => ["split", "personal", includeDeleted ? "all" : "active"],
};

const noRetryOn4xx = (failureCount, error) => {
  const status = error && error.response && error.response.status;
  if (status && status < 500) return false;
  return failureCount < 2;
};

export const useOverallBalances = () => useQuery({ queryKey: overviewKeys.balances, queryFn: splitApi.getOverallBalances, retry: noRetryOn4xx });
export const usePersonBalance = (key) => useQuery({ queryKey: overviewKeys.person(key), queryFn: () => splitApi.getPersonBalance(key), enabled: Boolean(key), retry: noRetryOn4xx });
export const useSplitHome = () => useQuery({ queryKey: overviewKeys.home, queryFn: splitApi.getSplitHome, retry: noRetryOn4xx });
export const useDashboardSummary = ({ enabled = true } = {}) =>
  useQuery({ queryKey: overviewKeys.summary, queryFn: splitApi.getDashboardSummary, enabled, retry: 1, staleTime: 60 * 1000 });
export const useSpending = (params) => useQuery({ queryKey: overviewKeys.spending(params), queryFn: () => splitApi.getSpending(params), retry: noRetryOn4xx, placeholderData: (prev) => prev });

export const usePersonalExpenses = (includeDeleted = false) =>
  useInfiniteQuery({
    queryKey: overviewKeys.personal(includeDeleted),
    queryFn: ({ pageParam }) => splitApi.listPersonalExpenses({ cursor: pageParam, includeDeleted }),
    initialPageParam: null,
    getNextPageParam: (last) => (last && last.nextCursor) || undefined,
    retry: noRetryOn4xx,
  });

const ACTIONS = {
  create: [splitApi.createPersonalExpense, "Expense added"],
  update: [splitApi.updatePersonalExpense, "Expense updated"],
  delete: [splitApi.deletePersonalExpense, "Expense deleted"],
  restore: [splitApi.restorePersonalExpense, "Expense restored"],
};

/** One mutation for all personal-expense actions: { action, ...variables }. */
export const usePersonalExpenseAction = ({ onDone } = {}) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ action, ...variables }) => ACTIONS[action][0](variables),
    onSuccess: (result, variables) => {
      queryClient.invalidateQueries({ queryKey: ["split", "personal"] });
      queryClient.invalidateQueries({ queryKey: ["split", "spending"] });
      queryClient.invalidateQueries({ queryKey: overviewKeys.home });
      queryClient.invalidateQueries({ queryKey: overviewKeys.summary });
      toast.success(ACTIONS[variables.action][1]);
      if (onDone) onDone(result, variables);
    },
    onError: (error, variables) => {
      if (!variables.quiet) toast.error(errorMessage(error));
    },
  });
};
