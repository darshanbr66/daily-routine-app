import { createContext, useContext } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { setCurrency } from "../api/savings.api";
import { formatMoney } from "../lib/currency";
import { savingsKeys } from "./savingsKeys";
import { useSavingsUserId } from "./useSavings";

/** The user's currency code, given by SavingsPage. */
export const CurrencyContext = createContext("INR");

/** Returns money(amount): the amount in the user's currency. */
export const useMoney = () => {
  const currency = useContext(CurrencyContext);
  return (amount) => formatMoney(amount, currency);
};

export const useSetCurrency = () => {
  const queryClient = useQueryClient();
  const userId = useSavingsUserId();

  return useMutation({
    mutationFn: setCurrency,

    onSuccess: ({ currency }) => {
      const queryKey = savingsKeys.years(userId);
      // A reload already on its way would bring back the old one
      queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(
        queryKey,
        (range) => range && { ...range, currency }
      );
      toast.success("Currency saved");
    },

    onError: (error) => {
      toast.error(
        error?.response?.data?.message ||
          "Couldn't reach the server. Please try again."
      );
    },
  });
};
