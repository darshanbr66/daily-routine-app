import { useUserNotes } from "../hooks/useUserNotes";
import UserContentTab from "./UserContentTab";
import UserNoteCard from "./UserNoteCard";

const DEFAULTS = { search: "", category: "all", isPinned: "all" };
const FILTERS = [
  {
    name: "category",
    label: "Category",
    options: [
      ["all", "All Categories"],
      ["personal", "Personal"],
      ["work", "Work"],
      ["study", "Study"],
      ["ideas", "Ideas"],
      ["other", "Other"],
    ],
  },
  {
    name: "isPinned",
    label: "Pinned",
    options: [
      ["all", "Pinned or Not"],
      ["true", "Pinned"],
      ["false", "Not Pinned"],
    ],
  },
];

function UserNotes() {
  return (
    <UserContentTab
      name="notes"
      useContent={useUserNotes}
      defaults={DEFAULTS}
      searchLabel="Search note titles"
      filters={FILTERS}
    >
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
