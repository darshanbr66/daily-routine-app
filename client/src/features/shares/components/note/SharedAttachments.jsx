import { useRef, useState } from "react";
import {
  Download,
  Eye,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Presentation,
  Replace,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import {
  ACCEPTED_FILE_TYPES,
  MAX_ATTACHMENT_SIZE_MB,
  formatFileSize,
  isPreviewable,
} from "@/features/notes/hooks/useNoteAttachments";

import {
  deleteSharedAttachment,
  fetchPublicAttachment,
  replaceSharedAttachment,
  uploadSharedAttachment,
} from "../../api/share.api";

const apiError = (error, fallback) =>
  error.response?.data?.message || fallback;

// The link was downgraded, stopped or expired, or the session ended
const accessChanged = (error) =>
  [401, 403, 404, 410].includes(error.response?.status);

const FILE_TYPES = [
  { test: (m) => m.startsWith("image/"), icon: ImageIcon, label: "Image", tone: "bg-sky-50 text-sky-600" },
  { test: (m) => m === "application/pdf", icon: FileText, label: "PDF", tone: "bg-rose-50 text-rose-600" },
  { test: (m) => /sheet|excel|csv/.test(m), icon: FileSpreadsheet, label: "Spreadsheet", tone: "bg-emerald-50 text-emerald-600" },
  { test: (m) => /presentation|powerpoint/.test(m), icon: Presentation, label: "Presentation", tone: "bg-amber-50 text-amber-600" },
  { test: (m) => /word/.test(m), icon: FileText, label: "Document", tone: "bg-indigo-50 text-indigo-600" },
  { test: (m) => m === "text/plain", icon: FileText, label: "Text", tone: "bg-slate-100 text-slate-600" },
];

const typeOf = (mimeType = "") =>
  FILE_TYPES.find((t) => t.test(mimeType)) || {
    icon: FileArchive,
    label: "File",
    tone: "bg-slate-100 text-slate-600",
  };

const extensionOf = (name = "") => {
  const dot = name.lastIndexOf(".");
  return dot > 0 && name.length - dot <= 6
    ? name.slice(dot + 1).toUpperCase()
    : null;
};

const openSharedAttachment = async (token, attachment, download) => {
  const viewWindow = download ? null : window.open("", "_blank");

  try {
    const blob = await fetchPublicAttachment({
      token,
      fileId: attachment.fileId,
    });

    const url = URL.createObjectURL(
      new Blob([blob], { type: attachment.mimeType })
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

    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch {
    viewWindow?.close();
    toast.error("Failed to open file.");
  }
};

const tooLarge = (file) => file.size > MAX_ATTACHMENT_SIZE_MB * 1024 * 1024;

function IconAction({ icon: Icon, label, onClick, loading, destructive, disabled }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      title={label}
      aria-label={label}
      disabled={disabled || loading}
      onClick={onClick}
      className={cn(
        "text-slate-500 hover:text-slate-900",
        destructive && "hover:bg-red-50 hover:text-red-600"
      )}
    >
      {loading ? <Loader2 className="animate-spin" /> : <Icon />}
    </Button>
  );
}

function AttachmentCard({
  token,
  attachment,
  canManage,
  busy,
  onReplace,
  onDelete,
}) {
  const type = typeOf(attachment.mimeType);
  const Icon = type.icon;
  const previewable = isPreviewable(attachment.mimeType);
  const ext = extensionOf(attachment.filename);

  return (
    <li className="group flex min-w-0 items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 transition hover:border-slate-300 hover:shadow-sm">
      <span
        className={cn(
          "flex h-11 w-11 shrink-0 items-center justify-center rounded-lg",
          type.tone
        )}
      >
        <Icon className="h-5 w-5" />
      </span>

      <div className="min-w-0 flex-1" title={attachment.filename}>
        <button
          type="button"
          onClick={() => openSharedAttachment(token, attachment, !previewable)}
          className="block w-full truncate text-left text-sm font-medium text-slate-900 hover:text-indigo-600"
        >
          {attachment.filename}
        </button>
        <p className="mt-0.5 truncate text-xs text-slate-500">
          {[ext || type.label, formatFileSize(attachment.size)]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>

      <div className="flex shrink-0 items-center">
        {previewable && (
          <IconAction
            icon={Eye}
            label="Preview"
            onClick={() => openSharedAttachment(token, attachment, false)}
          />
        )}
        <IconAction
          icon={Download}
          label="Download"
          onClick={() => openSharedAttachment(token, attachment, true)}
        />
        {canManage && (
          <>
            <IconAction
              icon={Replace}
              label="Replace"
              loading={busy === "replace"}
              disabled={Boolean(busy)}
              onClick={onReplace}
            />
            <IconAction
              icon={Trash2}
              label="Delete"
              destructive
              loading={busy === "delete"}
              disabled={Boolean(busy)}
              onClick={onDelete}
            />
          </>
        )}
      </div>
    </li>
  );
}

/**
 * Attachments of a shared note. Owner and editors (when attachments are
 * shared) can upload, replace and delete; everyone can preview/download.
 */
function SharedAttachments({ token, share, onShareUpdated, onAccessLost }) {
  const uploadRef = useRef(null);
  const replaceRef = useRef(null);
  const replaceTarget = useRef(null);

  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState({}); // fileId -> "replace" | "delete"

  const attachments = share.note.attachments;
  const canManage = share.canManageAttachments;
  const max = share.maxAttachments ?? 10;
  const full = attachments.length >= max;

  if (!attachments.length && !canManage) return null;

  const setItemBusy = (fileId, state) =>
    setBusy((prev) => ({ ...prev, [fileId]: state }));

  const handleUpload = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";

    let room = max - attachments.length;

    setUploading(true);
    for (const file of files) {
      if (room <= 0) {
        toast.error(`A note can have at most ${max} attachments.`);
        break;
      }
      if (tooLarge(file)) {
        toast.error(`${file.name} is larger than ${MAX_ATTACHMENT_SIZE_MB}MB.`);
        continue;
      }

      try {
        const res = await uploadSharedAttachment({ token, file });
        onShareUpdated(res);
        room -= 1;
        toast.success(`${file.name} uploaded.`);
      } catch (error) {
        toast.error(`${file.name}: ${apiError(error, "upload failed.")}`);
        if (accessChanged(error)) {
          onAccessLost();
          break;
        }
      }
    }
    setUploading(false);
  };

  const startReplace = (attachment) => {
    replaceTarget.current = attachment;
    replaceRef.current?.click();
  };

  const handleReplace = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    const target = replaceTarget.current;
    if (!file || !target) return;

    if (tooLarge(file)) {
      toast.error(`${file.name} is larger than ${MAX_ATTACHMENT_SIZE_MB}MB.`);
      return;
    }

    setItemBusy(target.fileId, "replace");
    try {
      const res = await replaceSharedAttachment({
        token,
        fileId: target.fileId,
        file,
      });
      onShareUpdated(res);
      toast.success(`${target.filename} replaced with ${file.name}.`);
    } catch (error) {
      toast.error(apiError(error, "Failed to replace file."));
      if (accessChanged(error)) onAccessLost();
    } finally {
      setItemBusy(target.fileId, null);
    }
  };

  const handleDelete = async (attachment) => {
    setItemBusy(attachment.fileId, "delete");
    try {
      const res = await deleteSharedAttachment({
        token,
        fileId: attachment.fileId,
      });
      onShareUpdated(res);
      toast.success(`${attachment.filename} deleted.`);
    } catch (error) {
      toast.error(apiError(error, "Failed to delete file."));
      if (accessChanged(error)) onAccessLost();
    } finally {
      setItemBusy(attachment.fileId, null);
    }
  };

  return (
    <section
      className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
      aria-labelledby="attachments-heading"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2
          id="attachments-heading"
          className="flex items-center gap-2 text-sm font-semibold text-slate-900"
        >
          <Paperclip className="h-4 w-4 text-slate-500" />
          Attachments
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
            {attachments.length}
            {canManage && ` / ${max}`}
          </span>
        </h2>

        {canManage && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={uploading || full}
            onClick={() => uploadRef.current?.click()}
          >
            {uploading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Upload className="h-4 w-4" />
            )}
            {uploading ? "Uploading..." : "Upload"}
          </Button>
        )}
      </div>

      {canManage && (
        <>
          <input
            ref={uploadRef}
            type="file"
            multiple
            accept={ACCEPTED_FILE_TYPES}
            className="hidden"
            onChange={handleUpload}
          />
          <input
            ref={replaceRef}
            type="file"
            accept={ACCEPTED_FILE_TYPES}
            className="hidden"
            onChange={handleReplace}
          />
        </>
      )}

      {attachments.length === 0 ? (
        <button
          type="button"
          onClick={() => uploadRef.current?.click()}
          disabled={uploading}
          className="flex w-full flex-col items-center gap-1.5 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 px-4 py-8 text-center transition hover:border-indigo-300 hover:bg-indigo-50/40"
        >
          <Upload className="h-5 w-5 text-slate-400" />
          <span className="text-sm font-medium text-slate-700">
            Upload files
          </span>
          <span className="text-xs text-slate-500">
            Images, PDF, Word, Excel, PowerPoint, TXT or CSV · up to{" "}
            {MAX_ATTACHMENT_SIZE_MB}MB each
          </span>
        </button>
      ) : (
        <ul className="grid gap-2.5 sm:grid-cols-2">
          {attachments.map((attachment) => (
            <AttachmentCard
              key={attachment.fileId}
              token={token}
              attachment={attachment}
              canManage={canManage}
              busy={busy[attachment.fileId]}
              onReplace={() => startReplace(attachment)}
              onDelete={() => handleDelete(attachment)}
            />
          ))}
        </ul>
      )}

      {canManage && full && (
        <p className="mt-3 text-xs text-slate-500">
          This note has reached the limit of {max} attachments. Delete or
          replace a file to add another.
        </p>
      )}
    </section>
  );
}

export default SharedAttachments;
