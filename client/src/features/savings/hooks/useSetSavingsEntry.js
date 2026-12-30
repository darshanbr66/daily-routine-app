import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { setSavingsEntry } from "../api/savings.api";
import { createSaveQueue } from "../lib/saveQueue";
import { formatMoney } from "../lib/currency";
import { withDaySaved, withEntry } from "../lib/yearState";
import { savingsKeys } from "./savingsKeys";
import { useSavingsUserId } from "./useSavings";

/**
 * Returns setEntry({ year, day, saved }). The tick shows at once, goes
 * back if the save fails, and is replaced by the server's data once that
 * year has nothing left to send. Every save names its own year, so
 * switching years meanwhile is safe.
 */
export const useSetSavingsEntry = () => {
  const queryClient = useQueryClient();
  const userId = useSavingsUserId();

  return useMemo(() => {
    const queue = createSaveQueue({
      send: async (change) => {
        const { entry, returnedToExtra } = await setSavingsEntry(change);
        if (returnedToExtra > 0) {
          const range = queryClient.getQueryData(savingsKeys.years(userId));
          toast.info(
            `${formatMoney(returnedToExtra, range?.currency)} returned to Extra Savings`
          );
          queryClient.invalidateQueries({
            queryKey: savingsKeys.extra(userId),
          });
        }
        return entry;
      },

      onError: (error, { year, entry }) => {
        queryClient.setQueryData(savingsKeys.year(userId, year), (data) =>
          withEntry(data, entry)
        );
        toast.error(
          error?.response?.data?.message ||
            "Couldn't save this change. Please try again."
        );
      },

      onIdle: (year) => {
        for (const queryKey of [
          savingsKeys.year(userId, year),
          savingsKeys.day(userId, year),
          savingsKeys.history(userId, year),
          savingsKeys.years(userId),
        ]) {
          queryClient.invalidateQueries({ queryKey });
        }
      },
    });

    return ({ year, day, saved }) => {
      const queryKey = savingsKeys.year(userId, year);
      // A reload already on its way would bring back the old state
      queryClient.cancelQueries({ queryKey });
      const data = queryClient.getQueryData(queryKey);
      queryClient.setQueryData(queryKey, withDaySaved(data, day, saved));
      queue.set({ year, day, saved, entry: data.entries[day - 1] });
    };
  }, [queryClient, userId]);
};
