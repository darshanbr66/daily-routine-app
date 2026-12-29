import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";

import {
  allocateExtra,
  depositExtra,
  getExtraBalance,
  getExtraTransactions,
  reverseExtraTransaction,
} from "../api/savings.api";
import { withEntry } from "../lib/yearState";
import { savingsKeys } from "./savingsKeys";
import { useSavingsUserId } from "./useSavings";

export const useExtraBalance = () => {
  const userId = useSavingsUserId();

  return useQuery({
    queryKey: savingsKeys.extraBalance(userId),
    queryFn: getExtraBalance,
    enabled: Boolean(userId),
  });
};

export const useExtraTransactions = (enabled) => {
  const userId = useSavingsUserId();

  return useInfiniteQuery({
    queryKey: savingsKeys.extraTransactions(userId),
    queryFn: ({ pageParam }) => getExtraTransactions({ cursor: pageParam }),
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: Boolean(userId) && enabled,
  });
};

/**
 * Every Extra Savings transaction answers with the new balance and, for
 * a challenge day, the day itself: both are shown straight away.
 */
const useExtraMutation = (mutationFn, successMessage) => {
  const queryClient = useQueryClient();
  const userId = useSavingsUserId();

  return useMutation({
    mutationFn,

    onSuccess: ({ balance, year, entry }) => {
      queryClient.setQueryData(savingsKeys.extraBalance(userId), { balance });
      queryClient.invalidateQueries({
        queryKey: savingsKeys.extraTransactions(userId),
      });

      if (entry) {
        const yearKey = savingsKeys.year(userId, year);
        queryClient.cancelQueries({ queryKey: yearKey });
        queryClient.setQueryData(yearKey, (data) => withEntry(data, entry));
        for (const queryKey of [
          savingsKeys.day(userId, year),
          savingsKeys.history(userId, year),
          savingsKeys.years(userId),
        ]) {
          queryClient.invalidateQueries({ queryKey });
        }
      }
      toast.success(successMessage);
    },

    onError: (error) => {
      toast.error(
        error?.response?.data?.message ||
          "Couldn't reach the server. Try again: it won't be done twice."
      );
      // Refused because something changed elsewhere, e.g. on another device
      if (error?.response?.status === 409) {
        queryClient.invalidateQueries({ queryKey: ["savings", userId] });
      }
    },
  });
};

export const useDepositExtra = () =>
  useExtraMutation(depositExtra, "Added to Extra Savings");

export const useAllocateExtra = () =>
  useExtraMutation(allocateExtra, "Extra Savings used");

export const useReverseExtra = () =>
  useExtraMutation(reverseExtraTransaction, "Transaction reversed");
