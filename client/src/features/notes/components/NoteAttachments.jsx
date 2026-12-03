import { useEffect, useRef, useState } from "react";
import {
  Download,
  Eye,
  Loader2,
  Paperclip,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

import {
  ACCEPTED_FILE_TYPES,
  MAX_ATTACHMENTS_PER_NOTE,
  MAX_ATTACHMENT_SIZE_MB,
  isPreviewable,
  openAttachment,
  useDeleteAttachment,
  useUploadAttachment,
} from "../hooks/useNoteAttachments";

import AttachmentItem, {
  AttachmentAction,
} from "./AttachmentItem";

const EMPTY = [];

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

    const room =
      MAX_ATTACHMENTS_PER_NOTE -
      attachments.length -
      pendingFiles.length;

    if (valid.length > room) {
      toast.error(
        `A note can have at most ${MAX_ATTACHMENTS_PER_NOTE} attachments.`
      );
      valid.splice(Math.max(room, 0));
    }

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

  const totalCount =
    attachments.length + pendingFiles.length;

  const hasItems = totalCount > 0;

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <Paperclip className="h-4 w-4" />
          Attachments
          {totalCount > 0 && (
            <span className="text-xs font-normal text-slate-500">
              ({totalCount}/{MAX_ATTACHMENTS_PER_NOTE})
            </span>
          )}
        </span>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={
            uploadMutation.isPending ||
            totalCount >= MAX_ATTACHMENTS_PER_NOTE
          }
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
        <ul className="space-y-2">
          {attachments.map((attachment) => {
            const previewable = isPreviewable(
              attachment.mimeType
            );

            return (
              <AttachmentItem
                key={attachment.fileId}
                filename={attachment.filename}
                mimeType={attachment.mimeType}
                size={attachment.size}
                onOpen={() =>
                  openAttachment(noteId, attachment, {
                    download: !previewable,
                  })
                }
                actions={
                  <>
                    {previewable && (
                      <AttachmentAction
                        icon={Eye}
                        label="View"
                        onClick={() =>
                          openAttachment(noteId, attachment)
                        }
                      />
                    )}

                    <AttachmentAction
                      icon={Download}
                      label="Download"
                      onClick={() =>
                        openAttachment(noteId, attachment, {
                          download: true,
                        })
                      }
                    />

                    <AttachmentAction
                      icon={Trash2}
                      label="Delete"
                      destructive
                      loading={
                        deletingId === attachment.fileId
                      }
                      onClick={() =>
                        handleDelete(attachment)
                      }
                    />
                  </>
                }
              />
            );
          })}

          {pendingFiles.map((file, index) => (
            <AttachmentItem
              key={`${file.name}-${index}`}
              pending
              filename={file.name}
              mimeType={file.type}
              size={file.size}
              note="Waiting to upload"
              actions={
                <AttachmentAction
                  icon={Trash2}
                  label="Remove"
                  destructive
                  onClick={() => removePending(index)}
                />
              }
            />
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
