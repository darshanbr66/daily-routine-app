import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { setStartDate } from "../api/savings.api";
import { savingsKeys } from "./savingsKeys";
import { useSavingsUserId } from "./useSavings";

/** Every day gets another date, so what was loaded before is dropped. */
export const useSetStartDate = () => {
  const queryClient = useQueryClient();
  const userId = useSavingsUserId();

  return useMutation({
    mutationFn: setStartDate,

    onSuccess: (range) => {
      queryClient.setQueryData(savingsKeys.years(userId), range);
      for (const name of ["year", "day", "history"]) {
        queryClient.resetQueries({ queryKey: ["savings", userId, name] });
      }
      toast.success("Challenge start date saved");
    },

    onError: (error) => {
      toast.error(
        error?.response?.data?.message ||
          "Couldn't reach the server. Please try again."
      );
      // Already saved something, e.g. on another device
      if (error?.response?.status === 409) {
        queryClient.invalidateQueries({ queryKey: ["savings", userId] });
      }
    },
  });
};
