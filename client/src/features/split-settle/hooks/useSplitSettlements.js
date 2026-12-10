import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as splitApi from "../api/split.api";
import { errorMessage } from "../lib/errors";
import { splitKeys } from "./useSplitGroups";
import { invalidateBalances } from "./useSplitBalances";
import { expenseKeys } from "./useSplitExpenses";

/**
 * Phase 5 settlements. Query keys are group-scoped ("settlements",
 * "settlement", "transitions") so lib/balances.js purgeAction removes them
 * when the group is hidden. Every write refreshes balances, the group and
 * the settlement caches.
 */
export const settlementKeys = {
  list: (groupId, status) => ["split", "settlements", groupId, status || "all"],
  lists: (groupId) => ["split", "settlements", groupId],
  one: (groupId, id) => ["split", "settlement", groupId, id],
  transitions: (groupId, id) => ["split", "transitions", groupId, id],
};

const noRetryOn4xx = (failureCount, error) => {
  const status = error && error.response && error.response.status;
  if (status && status < 500) return false;
  return failureCount < 2;
};

export const useSettlements = (groupId, { status, enabled = true } = {}) =>
  useInfiniteQuery({
    queryKey: settlementKeys.list(groupId, status),
    queryFn: ({ pageParam }) => splitApi.listSettlements({ groupId, status, cursor: pageParam }),
    initialPageParam: null,
    getNextPageParam: (last) => (last && last.nextCursor) || undefined,
    enabled: Boolean(groupId) && enabled,
    retry: noRetryOn4xx,
  });

export const useSettlement = (groupId, settlementId, { enabled = true } = {}) =>
  useQuery({
    queryKey: settlementKeys.one(groupId, settlementId),
    queryFn: () => splitApi.getSettlement({ groupId, settlementId }),
    enabled: Boolean(groupId && settlementId) && enabled,
    retry: noRetryOn4xx,
  });

export const useTransitions = (groupId, settlementId, { enabled = true } = {}) =>
  useQuery({
    queryKey: settlementKeys.transitions(groupId, settlementId),
    queryFn: () => splitApi.listTransitions({ groupId, settlementId }),
    enabled: Boolean(groupId && settlementId) && enabled,
    retry: noRetryOn4xx,
  });

const useAfterSettlementWrite = () => {
  const queryClient = useQueryClient();
  return (groupId, result) => {
    if (result && result.settlement) queryClient.setQueryData(settlementKeys.one(groupId, result.settlement.id), (old) => ({ ...(old || {}), ...result.settlement }));
    queryClient.invalidateQueries({ queryKey: settlementKeys.lists(groupId) });
    queryClient.invalidateQueries({ queryKey: ["split", "settlement", groupId] });
    queryClient.invalidateQueries({ queryKey: ["split", "transitions", groupId] });
    queryClient.invalidateQueries({ queryKey: splitKeys.group(groupId) });
    queryClient.invalidateQueries({ queryKey: ["split", "groups"] });
    invalidateBalances(queryClient, groupId);
  };
};

/**
 * Record a payment or a waiver. Errors the form handles itself
 * (OVERPAYMENT_CONFIRMATION_REQUIRED, WAIVER_EXCEEDS_DEBT, validation)
 * are left to the caller.
 */
export const useRecordSettlement = ({ onDone } = {}) => {
  const afterWrite = useAfterSettlementWrite();
  return useMutation({
    mutationFn: (variables) => (variables.waiver ? splitApi.recordWaiver(variables) : splitApi.recordPayment(variables)),
    onSuccess: (result, variables) => {
      afterWrite(variables.groupId, result);
      if (onDone) onDone(result, variables);
    },
  });
};

const SUCCESS = { confirm: "Confirmed", reject: "Rejected", cancel: "Cancelled", reversal: "Request sent", remind: "Reminder sent" };

/** confirm / reject / cancel / reversal. The caller passes { quiet: true } to handle errors itself. */
export const useSettlementAction = ({ onDone } = {}) => {
  const afterWrite = useAfterSettlementWrite();
  return useMutation({
    mutationFn: splitApi.settlementAction,
    onSuccess: (result, variables) => {
      afterWrite(variables.groupId, result);
      toast.success(SUCCESS[variables.action] || "Done");
      if (onDone) onDone(result, variables);
    },
    onError: (error, variables) => {
      if (!variables.quiet) toast.error(errorMessage(error));
      afterWrite(variables.groupId, null);
    },
  });
};

/** Expense dispute flags (no financial effect). */
export const useExpenseFlag = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables) => (variables.resolve ? splitApi.resolveExpenseFlag(variables) : splitApi.flagExpense(variables)),
    onSuccess: (result, variables) => {
      if (result && result.expense) queryClient.setQueryData(expenseKeys.one(variables.groupId, result.expense.id), result.expense);
      queryClient.invalidateQueries({ queryKey: expenseKeys.lists(variables.groupId) });
      toast.success(variables.resolve ? "Flag resolved" : "Expense flagged");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
};
