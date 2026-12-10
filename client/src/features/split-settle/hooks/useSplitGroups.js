import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as splitApi from "../api/split.api";
import { errorCode, errorMessage } from "../lib/errors";

/**
 * React Query hooks for groups and members. Every mutation that returns
 * the group view writes it straight into the cache (no refetch flash)
 * and invalidates the group list.
 */
export const splitKeys = {
  all: ["split"],
  groups: (includeFormer) => ["split", "groups", includeFormer ? "former" : "active"],
  group: (groupId) => ["split", "group", groupId],
  invite: (token) => ["split", "invite", token],
};

const noRetryOn4xx = (failureCount, error) => {
  const status = error && error.response && error.response.status;
  if (status && status < 500) return false;
  return failureCount < 2;
};

export const useGroups = ({ includeFormer = false } = {}) =>
  useQuery({
    queryKey: splitKeys.groups(includeFormer),
    queryFn: () => splitApi.listGroups({ includeFormer }),
    retry: noRetryOn4xx,
  });

export const useGroup = (groupId) =>
  useQuery({
    queryKey: splitKeys.group(groupId),
    queryFn: () => splitApi.getGroup(groupId),
    enabled: Boolean(groupId),
    retry: noRetryOn4xx,
  });

/** A mutation that returns a group view. */
const useGroupMutation = (mutationFn, { success, onDone } = {}) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (view, variables) => {
      if (view && view.id) queryClient.setQueryData(splitKeys.group(view.id), view);
      queryClient.invalidateQueries({ queryKey: ["split", "groups"] });
      // membership changes (add, leave, remove, rename) change balance rows and names
      if (view && view.id) {
        queryClient.invalidateQueries({ queryKey: ["split", "balances", view.id] });
        queryClient.invalidateQueries({ queryKey: ["split", "member-balance", view.id] });
      }
      if (success) toast.success(typeof success === "function" ? success(view, variables) : success);
      if (onDone) onDone(view, variables);
    },
    onError: (error, variables) => {
      toast.error(errorMessage(error));
      // the view is stale when the server refused for a state reason
      const code = errorCode(error);
      const groupId = variables && variables.groupId;
      if (groupId && code !== "VALIDATION_ERROR") {
        queryClient.invalidateQueries({ queryKey: splitKeys.group(groupId) });
      }
    },
  });
};

export const useCreateGroup = (options) => useGroupMutation(splitApi.createGroup, { success: "Group created", ...options });
export const useUpdateGroup = (options) => useGroupMutation(splitApi.updateGroup, { success: "Group updated", ...options });
export const useArchiveGroup = (options) =>
  useGroupMutation(({ groupId }) => splitApi.archiveGroup(groupId), { success: "Group archived", ...options });
export const useUnarchiveGroup = (options) =>
  useGroupMutation(({ groupId }) => splitApi.unarchiveGroup(groupId), { success: "Group restored", ...options });
export const useAddMember = (options) => useGroupMutation(splitApi.addMember, { success: "Member added", ...options });
export const useUpdateMember = (options) => useGroupMutation(splitApi.updateMember, { success: "Member updated", ...options });
export const useRemoveMember = (options) => useGroupMutation(splitApi.removeMember, { success: "Member removed", ...options });
export const useLeaveGroup = (options) => useGroupMutation(splitApi.leaveGroup, { success: "You left the group", ...options });
export const useTransferOwnership = (options) =>
  useGroupMutation(splitApi.transferOwnership, { success: "Ownership transferred", ...options });

export const useDeleteGroup = ({ onDone } = {}) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ groupId }) => splitApi.deleteGroup(groupId),
    onSuccess: (_, { groupId }) => {
      queryClient.removeQueries({ queryKey: splitKeys.group(groupId) });
      queryClient.invalidateQueries({ queryKey: ["split", "groups"] });
      toast.success("Group deleted");
      if (onDone) onDone();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
};

export const useCreateInvite = () =>
  useMutation({
    mutationFn: splitApi.createInvite,
    onError: (error) => toast.error(errorMessage(error)),
  });

export const useRevokeInvites = () =>
  useMutation({
    mutationFn: splitApi.revokeInvites,
    onSuccess: (result) =>
      toast.success(result.revoked > 0 ? "Invite link revoked" : "There was no open invite link"),
    onError: (error) => toast.error(errorMessage(error)),
  });

export const useInvitePreview = (token) =>
  useQuery({
    queryKey: splitKeys.invite(token),
    queryFn: () => splitApi.previewInvite(token),
    enabled: Boolean(token),
    retry: noRetryOn4xx,
    staleTime: Infinity,
  });

export const useAcceptInvite = (options) => useGroupMutation((token) => splitApi.acceptInvite(token), { success: "You joined the group", ...options });
