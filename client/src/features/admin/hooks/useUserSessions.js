import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { getUserSessions, revokeUserSessions } from "../api/admin.api";
import { errorMessage } from "./useUserActions";

export const useUserSessions = (userId) =>
  useQuery({
    queryKey: ["admin", "user", userId, "sessions"],
    queryFn: () => getUserSessions(userId),
    enabled: Boolean(userId),
    retry: 1,
  });

/** One session, or all of them without a sessionId. */
export const useRevokeSessions = (userId) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (sessionId) => revokeUserSessions(userId, sessionId),
    onSuccess: () => toast.success("Signed out"),
    onError: (error) =>
      toast.error(errorMessage(error, "The session could not be ended.")),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin", "user", userId, "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["admin", "audit"] }),
      ]),
  });
};
