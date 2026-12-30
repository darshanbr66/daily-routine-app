import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";

import {
  deleteAnnouncement,
  getAnnouncement,
  getAnnouncements,
  getAudience,
  getDeliveries,
  getPreview,
  getSendingStatus,
  runAnnouncementAction,
  saveAnnouncement,
  uploadAnnouncementImage,
} from "../api/announcements.api";
import { isLive } from "../lib/announcementStatus";
import { errorMessage } from "./useUserActions";

const KEY = ["admin", "announcements"];
const REFRESH_MS = 30 * 1000;

export const useSendingStatus = () =>
  useQuery({ queryKey: [...KEY, "sending-status"], queryFn: getSendingStatus, retry: 1 });

export const useAnnouncements = (params) =>
  useQuery({
    queryKey: [...KEY, "list", params],
    queryFn: () => getAnnouncements(params),
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) => state.data?.items.some(isLive) && REFRESH_MS,
    retry: 1,
  });

export const useAnnouncement = (id) =>
  useQuery({
    queryKey: [...KEY, "one", id],
    queryFn: () => getAnnouncement(id),
    enabled: Boolean(id),
    refetchInterval: ({ state }) => state.data && isLive(state.data) && REFRESH_MS,
    retry: 1,
  });

export const useAudience = (id, search) =>
  useQuery({
    queryKey: [...KEY, "one", id, "audience", search],
    queryFn: () => getAudience(id, search),
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
    retry: 1,
  });

export const useDeliveries = (id, params, live) =>
  useQuery({
    queryKey: [...KEY, "one", id, "deliveries", params],
    queryFn: () => getDeliveries(id, params),
    placeholderData: keepPreviousData,
    refetchInterval: live && REFRESH_MS,
    retry: 1,
  });

export const usePreview = (id, enabled) =>
  useQuery({
    queryKey: [...KEY, "one", id, "preview"],
    queryFn: () => getPreview(id),
    enabled: Boolean(id) && enabled,
    retry: false,
  });

const useAnnouncementMutation = (mutationFn, fallback) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onError: (error) => toast.error(errorMessage(error, fallback)),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: KEY }),
        queryClient.invalidateQueries({ queryKey: ["admin", "audit"] }),
      ]),
  });
};

export const useSaveAnnouncement = () =>
  useAnnouncementMutation(saveAnnouncement, "The draft could not be saved.");

export const useAnnouncementAction = () =>
  useAnnouncementMutation(runAnnouncementAction, "That didn't work. Please try again.");

export const useDeleteAnnouncement = () =>
  useMutation({
    mutationFn: deleteAnnouncement,
    onError: (error) =>
      toast.error(errorMessage(error, "The draft could not be deleted.")),
  });

export const useUploadImage = () =>
  useMutation({
    mutationFn: uploadAnnouncementImage,
    onError: (error) =>
      toast.error(errorMessage(error, "The image could not be uploaded.")),
  });
