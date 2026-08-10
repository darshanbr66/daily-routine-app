import { useParams } from "react-router-dom";

import { useUserNotes } from "../hooks/useUserNotes";
import UserNoteCard from "./UserNoteCard";

function UserNotes() {
  const { id } = useParams();

  const {
    data: notes = [],
    isLoading,
    isError,
  } = useUserNotes(id);

  if (isLoading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          Loading notes...
        </p>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
        <p className="text-red-600">
          Failed to load notes.
        </p>
      </div>
    );
  }

  if (!notes.length) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          No notes found.
        </p>
      </div>
    );
  }

  return (
    <div className="grid gap-4 md:grid-cols-2">
      {notes.map((note) => (
        <UserNoteCard
          key={note._id}
          note={note}
        />
      ))}
    </div>
  );
}

export default UserNotes;