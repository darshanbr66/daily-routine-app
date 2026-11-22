import { useEffect, useRef, useState } from "react";
import {
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

import {
  ACCEPTED_FILE_TYPES,
  MAX_ATTACHMENT_SIZE_MB,
  formatFileSize,
  isPreviewable,
  openAttachment,
  useDeleteAttachment,
  useUploadAttachment,
} from "../hooks/useNoteAttachments";

const EMPTY = [];

function FileIcon({ mimeType }) {
  return mimeType?.startsWith("image/") ? (
    <ImageIcon className="h-4 w-4 shrink-0 text-slate-500" />
  ) : (
    <FileText className="h-4 w-4 shrink-0 text-slate-500" />
  );
}

/**
 * Attachments section for the note dialog.
 *
 * - Editing an existing note (noteId set): files upload immediately.
 * - Creating a note (no noteId): files are queued in `pendingFiles`
 *   and uploaded by the page after the note is created.
 */
function NoteAttachments({
  noteId = null,
  attachments: initialAttachments = EMPTY,
  pendingFiles = EMPTY,
  onPendingFilesChange,
}) {
  const inputRef = useRef(null);

  const [attachments, setAttachments] =
    useState(initialAttachments);

  const [deletingId, setDeletingId] =
    useState(null);

  useEffect(() => {
    setAttachments(initialAttachments);
  }, [initialAttachments]);

  const uploadMutation = useUploadAttachment();
  const deleteMutation = useDeleteAttachment();

  const handleFilesSelected = async (event) => {
    const selected = Array.from(
      event.target.files || []
    );

    // Allow re-selecting the same file later
    event.target.value = "";

    const valid = selected.filter((file) => {
      if (
        file.size >
        MAX_ATTACHMENT_SIZE_MB * 1024 * 1024
      ) {
        toast.error(
          `${file.name} is larger than ${MAX_ATTACHMENT_SIZE_MB}MB.`
        );
        return false;
      }
      return true;
    });

    if (!valid.length) return;

    if (!noteId) {
      onPendingFilesChange?.([
        ...pendingFiles,
        ...valid,
      ]);
      return;
    }

    for (const file of valid) {
      try {
        const response =
          await uploadMutation.mutateAsync({
            noteId,
            file,
          });

        setAttachments(
          response.data?.attachments ?? []
        );
      } catch {
        // toast handled in hook
      }
    }
  };

  const handleDelete = async (attachment) => {
    setDeletingId(attachment.fileId);

    try {
      const response =
        await deleteMutation.mutateAsync({
          noteId,
          fileId: attachment.fileId,
        });

      setAttachments(
        response.data?.attachments ?? []
      );
    } catch {
      // toast handled in hook
    } finally {
      setDeletingId(null);
    }
  };

  const removePending = (index) => {
    onPendingFilesChange?.(
      pendingFiles.filter((_, i) => i !== index)
    );
  };

  const hasItems =
    attachments.length > 0 ||
    pendingFiles.length > 0;

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <Paperclip className="h-4 w-4" />
          Attachments
        </span>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={uploadMutation.isPending}
          onClick={() =>
            inputRef.current?.click()
          }
        >
          {uploadMutation.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Upload className="h-4 w-4" />
          )}
          {uploadMutation.isPending
            ? "Uploading..."
            : "Upload file"}
        </Button>

        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPTED_FILE_TYPES}
          className="hidden"
          onChange={handleFilesSelected}
        />
      </div>

      {!hasItems && (
        <p className="text-xs text-slate-500">
          Images, PDF, Word, Excel, PowerPoint,
          TXT or CSV — up to{" "}
          {MAX_ATTACHMENT_SIZE_MB}MB each.
        </p>
      )}

      {hasItems && (
        <ul className="max-h-40 space-y-1 overflow-y-auto">
          {attachments.map((attachment) => (
            <li
              key={attachment.fileId}
              className="flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5"
            >
              <FileIcon
                mimeType={attachment.mimeType}
              />

              <button
                type="button"
                className="min-w-0 flex-1 truncate text-left text-sm hover:underline"
                title={attachment.filename}
                onClick={() =>
                  openAttachment(
                    noteId,
                    attachment,
                    {
                      download: !isPreviewable(
                        attachment.mimeType
                      ),
                    }
                  )
                }
              >
                {attachment.filename}
              </button>

              <span className="shrink-0 text-xs text-slate-500">
                {formatFileSize(attachment.size)}
              </span>

              {isPreviewable(
                attachment.mimeType
              ) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  title="View"
                  onClick={() =>
                    openAttachment(
                      noteId,
                      attachment
                    )
                  }
                >
                  <Eye className="h-4 w-4" />
                </Button>
              )}

              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                title="Download"
                onClick={() =>
                  openAttachment(
                    noteId,
                    attachment,
                    { download: true }
                  )
                }
              >
                <Download className="h-4 w-4" />
              </Button>

              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-red-500 hover:text-red-600"
                title="Delete"
                disabled={
                  deletingId === attachment.fileId
                }
                onClick={() =>
                  handleDelete(attachment)
                }
              >
                {deletingId ===
                attachment.fileId ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="h-4 w-4" />
                )}
              </Button>
            </li>
          ))}

          {pendingFiles.map((file, index) => (
            <li
              key={`${file.name}-${index}`}
              className="flex min-w-0 items-center gap-2 rounded-md border border-dashed px-2 py-1.5"
            >
              <FileIcon mimeType={file.type} />

              <span
                className="min-w-0 flex-1 truncate text-sm"
                title={file.name}
              >
                {file.name}
              </span>

              <span className="shrink-0 text-xs text-slate-500">
                {formatFileSize(file.size)}
              </span>

              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-red-500 hover:text-red-600"
                title="Remove"
                onClick={() =>
                  removePending(index)
                }
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      {pendingFiles.length > 0 && (
        <p className="text-xs text-slate-500">
          Files will upload when you create the
          note.
        </p>
      )}
    </div>
  );
}

export default NoteAttachments;
