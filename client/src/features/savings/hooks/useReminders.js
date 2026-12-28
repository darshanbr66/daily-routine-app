import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  confirmReminderCode,
  getReminderSettings,
  sendReminderCode,
  updateReminderSettings,
} from "../api/savings.api";
import { savingsKeys } from "./savingsKeys";
import { useSavingsUserId } from "./useSavings";

export const useReminderSettings = () => {
  const userId = useSavingsUserId();

  return useQuery({
    queryKey: savingsKeys.reminders(userId),
    queryFn: getReminderSettings,
    enabled: Boolean(userId),
  });
};

/** Every change answers with all the settings as they are now. */
const useReminderMutation = (mutationFn, successMessage) => {
  const queryClient = useQueryClient();
  const userId = useSavingsUserId();

  return useMutation({
    mutationFn,

    onSuccess: (settings) => {
      queryClient.setQueryData(savingsKeys.reminders(userId), settings);
      toast.success(successMessage);
    },

    onError: (error) => {
      toast.error(
        error?.response?.data?.message ||
          "Couldn't reach the server. Please try again."
      );
    },
  });
};

export const useUpdateReminders = () =>
  useReminderMutation(updateReminderSettings, "Reminder settings saved");

export const useSendReminderCode = () =>
  useReminderMutation(sendReminderCode, "Code sent. Check your email.");

export const useConfirmReminderCode = () =>
  useReminderMutation(confirmReminderCode, "Email confirmed");
