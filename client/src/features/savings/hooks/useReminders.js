import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  confirmReminderCode,
  getReminderSettings,
  sendReminderCode,
  updateReminderSettings,
} from "../api/savings.api";
import { codeSentMessage } from "../lib/reminders";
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

/**
 * Every change answers with all the settings as they are now.
 * successMessage: (settings) => what to tell the user.
 */
const useReminderMutation = (mutationFn, successMessage) => {
  const queryClient = useQueryClient();
  const userId = useSavingsUserId();

  return useMutation({
    mutationFn,

    onSuccess: (settings) => {
      queryClient.setQueryData(savingsKeys.reminders(userId), settings);
      toast.success(successMessage(settings));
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
  useReminderMutation(updateReminderSettings, () => "Reminder settings saved");

export const useSendReminderCode = () =>
  useReminderMutation(sendReminderCode, codeSentMessage);

export const useConfirmReminderCode = () =>
  useReminderMutation(confirmReminderCode, () => "Email confirmed");
