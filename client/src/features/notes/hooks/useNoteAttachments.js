import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  uploadNoteAttachment,
  deleteNoteAttachment,
  fetchNoteAttachment,
} from "../api/note.api";

export const MAX_ATTACHMENT_SIZE_MB = 10;

// Must match MAX_ATTACHMENTS_PER_NOTE on the server
export const MAX_ATTACHMENTS_PER_NOTE = 10;

export const ACCEPTED_FILE_TYPES =
  "image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv";

export const useUploadAttachment = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: uploadNoteAttachment,

    onSuccess: (response) => {
      queryClient.invalidateQueries({
        queryKey: ["notes"],
      });

      toast.success(
        response.message ||
          "File uploaded successfully."
      );
    },

    onError: (error) => {
      toast.error(
        error.response?.data?.message ||
          "Failed to upload file."
      );
    },
  });
};

export const useDeleteAttachment = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: deleteNoteAttachment,

    onSuccess: (response) => {
      queryClient.invalidateQueries({
        queryKey: ["notes"],
      });

      toast.success(
        response.message ||
          "File deleted successfully."
      );
    },

    onError: (error) => {
      toast.error(
        error.response?.data?.message ||
          "Failed to delete file."
      );
    },
  });
};

/**
 * Upload files queued while creating a new note.
 * Resolves after all uploads finish (failures are toasted).
 */
export const uploadPendingFiles = async (
  noteId,
  files = []
) => {
  let failed = 0;

  for (const file of files) {
    try {
      await uploadNoteAttachment({ noteId, file });
    } catch (error) {
      failed += 1;
      toast.error(
        `${file.name}: ${
          error.response?.data?.message ||
          "upload failed."
        }`
      );
    }
  }

  if (files.length && !failed) {
    toast.success(
      `${files.length} file${
        files.length > 1 ? "s" : ""
      } uploaded.`
    );
  }
};

/**
 * Open (view) or download an attachment.
 * The API requires an auth header, so the file is
 * fetched as a blob and served via an object URL.
 */
export const openAttachment = async (
  noteId,
  attachment,
  { download = false } = {}
) => {
  // Open the tab synchronously so popup blockers allow it
  const viewWindow = download
    ? null
    : window.open("", "_blank");

  try {
    const blob = await fetchNoteAttachment({
      noteId,
      fileId: attachment.fileId,
    });

    const url = URL.createObjectURL(
      new Blob([blob], {
        type: attachment.mimeType,
      })
    );

    if (viewWindow) {
      viewWindow.location.href = url;
    } else {
      const link = document.createElement("a");
      link.href = url;
      link.download = attachment.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
    }

    setTimeout(
      () => URL.revokeObjectURL(url),
      60_000
    );
  } catch {
    viewWindow?.close();
    toast.error("Failed to open file.");
  }
};

export const isPreviewable = (mimeType = "") =>
  mimeType.startsWith("image/") ||
  mimeType === "application/pdf" ||
  mimeType === "text/plain";

export const formatFileSize = (bytes = 0) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};
