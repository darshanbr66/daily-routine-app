import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  confirmEmailCode,
  getEmailPreferences,
  sendEmailCode,
  updateEmailPreferences,
} from "../api/emailPreferences.api";

const KEY = ["email-preferences"];

export const useEmailPreferences = () =>
  useQuery({ queryKey: KEY, queryFn: getEmailPreferences, retry: 1 });

const usePreferenceMutation = (mutationFn, message, fallback) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (preferences) => {
      queryClient.setQueryData(KEY, preferences);
      toast.success(message(preferences));
    },
    onError: (error) => toast.error(error?.response?.data?.message || fallback),
  });
};

export const useUpdateEmailPreferences = () =>
  usePreferenceMutation(
    updateEmailPreferences,
    ({ productUpdates }) =>
      productUpdates ? "Product updates are on" : "Product updates are off",
    "Your choice could not be saved."
  );

export const useSendEmailCode = () =>
  usePreferenceMutation(
    sendEmailCode,
    ({ emailVerified }) =>
      emailVerified ? "Your email is already confirmed" : "Code sent. Check your inbox.",
    "The code could not be sent."
  );

export const useConfirmEmailCode = () =>
  usePreferenceMutation(
    confirmEmailCode,
    () => "Email confirmed",
    "The code could not be checked."
  );
