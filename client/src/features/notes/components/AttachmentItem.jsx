import {
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Presentation,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { formatFileSize } from "../hooks/useNoteAttachments";

const iconFor = (mimeType = "") => {
  if (mimeType.startsWith("image/")) return ImageIcon;
  if (/sheet|excel|csv/.test(mimeType)) return FileSpreadsheet;
  if (/presentation|powerpoint/.test(mimeType)) return Presentation;
  return FileText;
};

/**
 * "a-very-long-report-name.pdf" -> ["a-very-long-report-name", ".pdf"]
 * so the extension stays visible when the name is truncated.
 */
const splitName = (name = "") => {
  const dot = name.lastIndexOf(".");

  if (dot <= 0 || name.length - dot > 8) return [name, ""];

  return [name.slice(0, dot), name.slice(dot)];
};

function FileName({ filename }) {
  const [base, ext] = splitName(filename);

  return (
    <span className="flex min-w-0 text-sm font-medium text-slate-800">
      <span className="truncate">{base}</span>
      {ext && <span className="shrink-0">{ext}</span>}
    </span>
  );
}

/**
 * Small icon button for an attachment row (view / download / delete).
 */
export function AttachmentAction({
  icon: Icon,
  label,
  onClick,
  loading = false,
  disabled = false,
  destructive = false,
}) {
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
        destructive && "text-red-500 hover:bg-red-50 hover:text-red-600"
      )}
    >
      {loading ? (
        <Loader2 className="animate-spin" />
      ) : (
        <Icon />
      )}
    </Button>
  );
}

/**
 * One attachment row, shared by the note dialog and the shared-note page
 * so both keep the same layout.
 *
 * The name gets all spare width and truncates (full name in the tooltip);
 * size sits on its own line; actions never shrink.
 */
function AttachmentItem({
  filename,
  mimeType,
  size,
  note,
  pending = false,
  onOpen,
  actions,
}) {
  const Icon = iconFor(mimeType);

  const details = [formatFileSize(size), note]
    .filter(Boolean)
    .join(" · ");

  return (
    <li
      className={cn(
        "flex min-w-0 items-center gap-3 rounded-lg border bg-white px-3 py-2",
        pending && "border-dashed bg-slate-50"
      )}
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100">
        <Icon className="h-4 w-4 text-slate-500" />
      </span>

      <div className="min-w-0 flex-1" title={filename}>
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className="block w-full min-w-0 text-left hover:underline"
          >
            <FileName filename={filename} />
          </button>
        ) : (
          <FileName filename={filename} />
        )}

        <p className="truncate text-xs text-slate-500">{details}</p>
      </div>

      {actions && (
        <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
      )}
    </li>
  );
}

export default AttachmentItem;
