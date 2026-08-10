function UserNoteCard({ note }) {
  return (
    <div
      className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
      style={{
        borderTopColor: note.color || "#e2e8f0",
        borderTopWidth: "4px",
      }}
    >
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <h3 className="min-w-0 flex-1 text-lg font-semibold text-slate-900">
            {note.title || "Untitled Note"}
          </h3>

          {note.isPinned && (
            <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-700">
              📌 Pinned
            </span>
          )}
        </div>

        <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-slate-600">
          {note.content || "No content"}
        </p>

        <div className="mt-5 flex flex-wrap items-center gap-2">
          {note.category && (
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium capitalize text-slate-700">
              {note.category}
            </span>
          )}
        </div>

        <div className="mt-5 border-t border-slate-100 pt-4">
          <div className="grid gap-3 text-xs text-slate-500 sm:grid-cols-2">
            <div>
              <span className="font-medium text-slate-600">
                Created:
              </span>{" "}
              {note.createdAt
                ? new Date(
                    note.createdAt
                  ).toLocaleDateString()
                : "-"}
            </div>

            <div>
              <span className="font-medium text-slate-600">
                Updated:
              </span>{" "}
              {note.updatedAt
                ? new Date(
                    note.updatedAt
                  ).toLocaleDateString()
                : "-"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default UserNoteCard;