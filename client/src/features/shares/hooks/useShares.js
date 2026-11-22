import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";

import {
  deleteShare,
  getReceivedShares,
  getSentShares,
  getShareForNote,
  upsertShare,
} from "../api/share.api";

export const useNoteShare = (noteId, enabled = true) =>
  useQuery({
    queryKey: ["shares", "note", noteId],
    queryFn: () => getShareForNote(noteId),
    enabled: Boolean(noteId) && enabled,
  });

export const useSentShares = () =>
  useQuery({
    queryKey: ["shares", "sent"],
    queryFn: getSentShares,
  });

export const useReceivedShares = () =>
  useQuery({
    queryKey: ["shares", "received"],
    queryFn: getReceivedShares,
  });

export const useUpsertShare = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: upsertShare,

    onSuccess: (response) => {
      queryClient.invalidateQueries({ queryKey: ["shares"] });
      toast.success(response.message || "Share settings saved.");
    },

    onError: (error) => {
      toast.error(
        error.response?.data?.message || "Failed to save share settings."
      );
    },
  });
};

export const useDeleteShare = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: deleteShare,

    onSuccess: (response) => {
      queryClient.invalidateQueries({ queryKey: ["shares"] });
      toast.success(response.message || "Sharing stopped.");
    },

    onError: (error) => {
      toast.error(
        error.response?.data?.message || "Failed to stop sharing."
      );
    },
  });
};

export const buildShareLink = (token) =>
  `${window.location.origin}/s/${token}`;

export const copyToClipboard = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Link copied.");
  } catch {
    toast.error("Couldn't copy. Select the link and copy it manually.");
  }
};
