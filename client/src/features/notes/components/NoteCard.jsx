import { Paperclip, Pin } from "lucide-react";

import { toPlainText } from "@/lib/richText";
import { noteSurfaceStyle } from "@/lib/noteColors";

function NoteCard({
  note,
  onClick,
}) {
  return (
    <button
      type="button"
      onClick={() => onClick?.(note)}
      className="flex min-h-[220px] flex-col rounded-xl border border-[color:var(--note-border)] p-4 text-left shadow-sm transition-all hover:-translate-y-1 hover:shadow-md"
      // Background is the user's colour; text colours are picked to stay readable on it
      style={noteSurfaceStyle(note.color)}
    >
      {/* Header */}

      <div className="mb-3 flex items-start justify-between">
        <h3 className="line-clamp-2 text-lg font-semibold text-[color:var(--note-fg)]">
          {note.title}
        </h3>

        {note.isPinned && (
          <Pin
            className="h-4 w-4 shrink-0 fill-current text-[color:var(--note-accent)]"
          />
        )}
      </div>

      {/* Content */}

      <p className="line-clamp-6 flex-1 whitespace-pre-wrap break-words text-sm text-[color:var(--note-body)]">
        {toPlainText(note.content) || "No content"}
      </p>

      {/* Footer */}

      <div className="mt-4 flex items-center justify-between border-t border-[color:var(--note-border)] pt-3">
        <span className="rounded-full bg-[color:var(--note-badge-bg)] px-2 py-1 text-xs font-medium capitalize text-[color:var(--note-badge-fg)]">
          {note.category}
        </span>

        {note.attachments?.length > 0 && (
          <span
            className="flex items-center gap-1 text-xs text-[color:var(--note-muted)]"
            title={`${note.attachments.length} attachment${
              note.attachments.length > 1 ? "s" : ""
            }`}
          >
            <Paperclip className="h-3.5 w-3.5" />
            {note.attachments.length}
          </span>
        )}

        <span className="text-xs text-[color:var(--note-muted)]">
          {new Date(
            note.updatedAt
          ).toLocaleDateString()}
        </span>
      </div>
    </button>
  );
}

export default NoteCard;