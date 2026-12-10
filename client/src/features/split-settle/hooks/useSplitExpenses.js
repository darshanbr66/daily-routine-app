import { useEffect, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as splitApi from "../api/split.api";
import { errorMessage } from "../lib/errors";
import { splitKeys } from "./useSplitGroups";
import { invalidateBalances } from "./useSplitBalances";

/**
 * Expenses, preview and receipts (Phase 3). After every money write the
 * group view is refetched (the header balance and expense count come
 * from it) and the expense lists are invalidated.
 */
export const expenseKeys = {
  list: (groupId, includeDeleted) => ["split", "expenses", groupId, includeDeleted ? "all" : "active"],
  lists: (groupId) => ["split", "expenses", groupId],
  one: (groupId, expenseId) => ["split", "expense", groupId, expenseId],
  revisions: (groupId, expenseId) => ["split", "revisions", groupId, expenseId],
  receipt: (groupId, expenseId, fileId) => ["split", "receipt", groupId, expenseId, fileId],
};

const noRetryOn4xx = (failureCount, error) => {
  const status = error && error.response && error.response.status;
  if (status && status < 500) return false;
  return failureCount < 2;
};

export const useExpenses = (groupId, { includeDeleted = false, enabled = true } = {}) =>
  useInfiniteQuery({
    queryKey: expenseKeys.list(groupId, includeDeleted),
    queryFn: ({ pageParam }) => splitApi.listExpenses({ groupId, cursor: pageParam, includeDeleted }),
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor || undefined,
    enabled: Boolean(groupId) && enabled,
    retry: noRetryOn4xx,
  });

/** One expense, seeded from the list row and kept fresh by every write. */
export const useExpense = (groupId, initial) =>
  useQuery({
    queryKey: expenseKeys.one(groupId, initial && initial.id),
    queryFn: () => splitApi.getExpense({ groupId, expenseId: initial.id }),
    enabled: Boolean(groupId && initial),
    initialData: initial || undefined,
    staleTime: 30 * 1000,
    retry: noRetryOn4xx,
  });

export const useRevisions = (groupId, expenseId, { enabled = true } = {}) =>
  useQuery({
    queryKey: expenseKeys.revisions(groupId, expenseId),
    queryFn: () => splitApi.listRevisions({ groupId, expenseId }),
    enabled: Boolean(groupId && expenseId) && enabled,
    retry: noRetryOn4xx,
  });

/** A debounced value (≈300 ms after typing stops — D2). */
export const useDebounced = (value, delay = 300) => {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
};

/**
 * Server-side split preview for a request body (or null when the form
 * can't be parsed yet). Results are display-only; saving recalculates.
 */
export const useSplitPreview = (body) => {
  const debouncedKey = useDebounced(body ? JSON.stringify(body) : null);
  const query = useQuery({
    queryKey: ["split", "preview", debouncedKey],
    queryFn: ({ signal }) => splitApi.previewSplit(JSON.parse(debouncedKey), { signal }),
    enabled: Boolean(debouncedKey),
    retry: false,
    staleTime: 60 * 1000,
    placeholderData: (previous) => previous,
  });
  // the request text the current result belongs to (compare before enabling Save)
  return { ...query, settledFor: debouncedKey };
};

/** Writes the fresh expense into caches and refreshes the group (balance, count). */
const useAfterWrite = () => {
  const queryClient = useQueryClient();
  return (groupId, result) => {
    if (result && result.expense) {
      queryClient.setQueryData(expenseKeys.one(groupId, result.expense.id), result.expense);
      queryClient.invalidateQueries({ queryKey: expenseKeys.revisions(groupId, result.expense.id) });
    }
    queryClient.invalidateQueries({ queryKey: expenseKeys.lists(groupId) });
    queryClient.invalidateQueries({ queryKey: splitKeys.group(groupId) });
    queryClient.invalidateQueries({ queryKey: ["split", "groups"] });
    invalidateBalances(queryClient, groupId);
  };
};

/**
 * Create / edit. Errors are NOT toasted here for the codes the sheet
 * handles itself (POSSIBLE_DUPLICATE, EXPENSE_CONFLICT, validation).
 */
export const useSaveExpense = ({ onDone } = {}) => {
  const afterWrite = useAfterWrite();
  return useMutation({
    mutationFn: (variables) => (variables.expenseId ? splitApi.updateExpense(variables) : splitApi.createExpense(variables)),
    onSuccess: (result, variables) => {
      afterWrite(variables.groupId, result);
      toast.success(variables.expenseId ? "Expense updated" : "Expense added");
      if (onDone) onDone(result, variables);
    },
  });
};

const useExpenseAction = (mutationFn, success) => {
  const afterWrite = useAfterWrite();
  return useMutation({
    mutationFn,
    onSuccess: (result, variables) => {
      afterWrite(variables.groupId, result);
      if (success) toast.success(success);
    },
    onError: (error, variables) => {
      toast.error(errorMessage(error));
      afterWrite(variables.groupId, null);
    },
  });
};

export const useDeleteExpense = () => useExpenseAction(splitApi.deleteExpense, "Expense deleted");
export const useRestoreExpense = () => useExpenseAction(splitApi.restoreExpense, "Expense restored");
export const useUploadReceipt = () => useExpenseAction(splitApi.uploadReceipt, "Receipt added");
export const useRemoveReceipt = () => useExpenseAction(splitApi.removeReceipt, "Receipt removed");

/**
 * An attached receipt as an object URL (revoked when no longer used).
 * Not fetched while the group's figures are hidden (R7: a receipt photo
 * shows amounts); when the bytes are purged the URL is revoked and gone.
 */
export const useReceiptUrl = (groupId, expenseId, fileId, { enabled = true } = {}) => {
  const query = useQuery({
    queryKey: expenseKeys.receipt(groupId, expenseId, fileId),
    queryFn: () => splitApi.fetchReceipt({ groupId, expenseId, fileId }),
    enabled: Boolean(groupId && expenseId && fileId) && enabled,
    retry: noRetryOn4xx,
    staleTime: Infinity,
  });
  const [url, setUrl] = useState(null);
  const blob = enabled ? query.data : undefined;
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return undefined;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return { ...query, url: enabled ? url : null };
};
