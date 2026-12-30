import { useUserNotes } from "../hooks/useUserNotes";
import UserContentTab from "./UserContentTab";
import UserNoteCard from "./UserNoteCard";

function UserNotes() {
  return (
    <UserContentTab name="notes" useContent={useUserNotes}>
      {({ items }) => (
        <div className="grid gap-4 md:grid-cols-2">
          {items.map((note) => (
            <UserNoteCard key={note._id} note={note} />
          ))}
        </div>
      )}
    </UserContentTab>
  );
}

export default UserNotes;
