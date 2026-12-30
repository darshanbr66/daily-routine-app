import { useState } from "react";
import { useParams } from "react-router-dom";

import RichContent from "@/components/common/RichContent";
import { Button } from "@/components/ui/button";

import { useShowNoteContent } from "../hooks/useUserActions";

/** The text is only fetched when asked for, and every time is recorded. */
function NoteContent({ note }) {
  const { id: userId } = useParams();
  const [content, setContent] = useState(null);
  const show = useShowNoteContent(userId);

  if (content === null) {
    return (
      <div className="mt-3 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">
        <p>
          This note is private. Opening it is recorded in the audit log.
        </p>
        <Button
          size="lg"
          variant="outline"
          className="mt-3"
          disabled={show.isPending}
          onClick={() =>
            show.mutate(note._id, {
              onSuccess: (data) => setContent(data.content),
            })
          }
        >
          {show.isPending ? "Opening..." : "Show content"}
        </Button>
      </div>
    );
  }

  return (
    <div className="mt-3">
      <div className="max-h-[240px] overflow-y-auto pr-2">
        <RichContent
          content={content}
          className="text-sm leading-6 text-slate-600"
        />
      </div>
      <Button
        size="lg"
        variant="outline"
        className="mt-3"
        onClick={() => {
          setContent(null);
          show.reset();
        }}
      >
        Hide content
      </Button>
    </div>
  );
}

function UserNoteCard({ note }) {
  return (
    <div
      className="flex h-full flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
      style={{
        borderTopColor: note.color || "#e2e8f0",
        borderTopWidth: "4px",
      }}
    >
      <div className="flex h-full flex-col p-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <h3 className="min-w-0 break-words text-lg font-semibold text-slate-900">
            {note.title || "Untitled Note"}
          </h3>

          {note.isPinned && (
            <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-700">
              📌 Pinned
            </span>
          )}
        </div>

        {/* Content */}
        <NoteContent note={note} />

        {/* Bottom section */}
        <div className="mt-auto">
          {/* Category */}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            {note.category && (
              <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium capitalize text-slate-700">
                {note.category}
              </span>
            )}
            {note.isShared && (
              <span className="rounded-full bg-blue-100 px-3 py-1 text-xs font-medium text-blue-700">
                Shared
              </span>
            )}
            {note.attachmentCount > 0 && (
              <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
                {note.attachmentCount}{" "}
                {note.attachmentCount === 1 ? "attachment" : "attachments"}
              </span>
            )}
          </div>

          {/* Dates */}
          <div className="mt-5 border-t border-slate-100 pt-4">
            <div className="grid gap-3 text-xs text-slate-500 sm:grid-cols-2">
              <div>
                <span className="font-medium text-slate-600">
                  Created:
                </span>{" "}
                {note.createdAt
                  ? new Date(note.createdAt).toLocaleDateString()
                  : "-"}
              </div>

              <div>
                <span className="font-medium text-slate-600">
                  Updated:
                </span>{" "}
                {note.updatedAt
                  ? new Date(note.updatedAt).toLocaleDateString()
                  : "-"}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default UserNoteCard;