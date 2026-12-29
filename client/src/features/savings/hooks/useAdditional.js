import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { addAdditional, reverseAdditional } from "../api/savings.api";
import { withEntry } from "../lib/yearState";
import { savingsKeys } from "./savingsKeys";
import { useSavingsUserId } from "./useSavings";

/** The answer has the day as it is now: it is shown straight away. */
const useAdditionalMutation = (mutationFn, successMessage) => {
  const queryClient = useQueryClient();
  const userId = useSavingsUserId();

  return useMutation({
    mutationFn,

    onSuccess: ({ year, entry }) => {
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

export const useAddAdditional = () =>
  useAdditionalMutation(addAdditional, "Amount added");

export const useReverseAdditional = () =>
  useAdditionalMutation(reverseAdditional, "Transaction reversed");
