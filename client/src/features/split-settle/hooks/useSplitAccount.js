import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as splitApi from "../api/split.api";
import { errorMessage } from "../lib/errors";

/**
 * Phase 6: activity feeds, notifications, preferences and the deletion
 * check. Group-scoped keys ("activity", groupId) are purged with the
 * group's other figures (lib/balances.js purgeAction); the cross-group
 * lists render amounts only as the server sends them (null while hidden).
 */
export const accountKeys = {
  groupActivity: (groupId) => ["split", "activity", groupId],
  myActivity: ["split", "my-activity"],
  notifications: ["split", "notifications"],
  preferences: ["split", "preferences"],
  deletionCheck: ["split", "deletion-check"],
  pending: ["split", "pending-settlements"],
};

const noRetryOn4xx = (failureCount, error) => {
  const status = error && error.response && error.response.status;
  if (status && status < 500) return false;
  return failureCount < 2;
};

export const useGroupActivity = (groupId, { enabled = true } = {}) =>
  useInfiniteQuery({
    queryKey: accountKeys.groupActivity(groupId),
    queryFn: ({ pageParam }) => splitApi.getGroupActivity({ groupId, cursor: pageParam }),
    initialPageParam: null,
    getNextPageParam: (last) => (last && last.nextCursor) || undefined,
    enabled: Boolean(groupId) && enabled,
    retry: noRetryOn4xx,
  });

export const useNotifications = ({ enabled = true } = {}) =>
  useInfiniteQuery({
    queryKey: accountKeys.notifications,
    queryFn: ({ pageParam }) => splitApi.listNotifications({ cursor: pageParam }),
    initialPageParam: null,
    getNextPageParam: (last) => (last && last.nextCursor) || undefined,
    enabled,
    refetchInterval: 60 * 1000,
    retry: noRetryOn4xx,
  });

export const useMarkRead = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: splitApi.markNotificationsRead,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: accountKeys.notifications }),
    onError: (error) => toast.error(errorMessage(error)),
  });
};

export const usePreferences = () => useQuery({ queryKey: accountKeys.preferences, queryFn: splitApi.getPreferences, retry: noRetryOn4xx });

export const useUpdatePreferences = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: splitApi.updatePreferences,
    onSuccess: (prefs) => {
      queryClient.setQueryData(accountKeys.preferences, prefs);
      toast.success("Settings saved");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
};

export const useDeletionCheck = () => useQuery({ queryKey: accountKeys.deletionCheck, queryFn: splitApi.getDeletionCheck, retry: noRetryOn4xx, staleTime: 0 });

export const usePendingSettlements = () => useQuery({ queryKey: accountKeys.pending, queryFn: splitApi.listPendingSettlements, retry: noRetryOn4xx });

export const useEmailInvite = () =>
  useMutation({
    mutationFn: splitApi.emailInvite,
    onSuccess: () => toast.success("Invite email on its way"),
    onError: (error) => toast.error(errorMessage(error)),
  });

export const useMyActivity = () =>
  useInfiniteQuery({
    queryKey: accountKeys.myActivity,
    queryFn: ({ pageParam }) => splitApi.getMyActivity({ cursor: pageParam }),
    initialPageParam: null,
    getNextPageParam: (last) => (last && last.nextCursor) || undefined,
    retry: noRetryOn4xx,
  });
