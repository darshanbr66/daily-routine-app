import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";

import {
  createNoteLink,
  deleteShare,
  getNoteLinks,
  getReceivedShares,
  getSentShares,
  getShareForNote,
  revokeNoteLink,
  updateNoteLink,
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

/* ----------------------------- Public links ---------------------------- */

const linksKey = (noteId) => ["shares", "links", noteId];

export const useNoteLinks = (noteId, enabled = true) =>
  useQuery({
    queryKey: linksKey(noteId),
    queryFn: () => getNoteLinks(noteId),
    enabled: Boolean(noteId) && enabled,
  });

export const linkErrorMessage = (error, fallback) =>
  error?.response?.data?.message || fallback;

/**
 * Link changes apply to the next request made with the link, so the
 * owner's list is refreshed after every change. Errors are shown by the
 * dialog (next to the action), not as a toast.
 */
const useLinkMutation = (mutationFn, noteId) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: linksKey(noteId) }),
  });
};

export const useCreateNoteLink = (noteId) =>
  useLinkMutation(createNoteLink, noteId);

export const useUpdateNoteLink = (noteId) =>
  useLinkMutation(updateNoteLink, noteId);

export const useRevokeNoteLink = (noteId) =>
  useLinkMutation(revokeNoteLink, noteId);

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
