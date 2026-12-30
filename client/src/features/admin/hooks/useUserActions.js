import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { showNoteContent, updateUserRole, updateUserStatus } from "../api/admin.api";

export const errorMessage = (error, fallback) =>
  error?.response?.data?.message || fallback;

/** Changes one user; lists, numbers and the audit log follow. */
const useUserChange = (mutationFn, message) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => toast.success(message),
    onError: (error) =>
      toast.error(errorMessage(error, "The change could not be saved.")),
    // Also after an error: someone else may have changed it first
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["admin"] }),
  });
};

export const useUpdateUserStatus = (userId) =>
  useUserChange((change) => updateUserStatus(userId, change), "Status updated");

export const useUpdateUserRole = (userId) =>
  useUserChange((role) => updateUserRole(userId, role), "Role updated");

/** A mutation, so the text is never cached and every view is recorded. */
export const useShowNoteContent = (userId) =>
  useMutation({
    mutationFn: (noteId) => showNoteContent(userId, noteId),
    gcTime: 0,
    onError: (error) =>
      toast.error(errorMessage(error, "The note could not be opened.")),
  });
