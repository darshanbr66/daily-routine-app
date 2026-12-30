import { useUserShares } from "../hooks/useUserShares";
import UserContentTab from "./UserContentTab";
import UserShareCard from "./UserShareCard";

const DEFAULTS = { direction: "sent", search: "", state: "all" };
const FILTERS = [
  {
    name: "direction",
    label: "Direction",
    options: [
      ["sent", "Shared by this user"],
      ["received", "Shared with this user"],
    ],
  },
  {
    name: "state",
    label: "State",
    options: [
      ["all", "All States"],
      ["active", "Active"],
      ["expired", "Expired"],
      ["stopped", "Stopped"],
    ],
  },
];

function UserShares() {
  return (
    <UserContentTab
      name="shared notes"
      useContent={useUserShares}
      defaults={DEFAULTS}
      searchLabel="Search note titles"
      filters={FILTERS}
    >
      {({ items }) => (
        <div className="space-y-4">
          {items.map((share) => (
            <UserShareCard key={share.id} share={share} />
          ))}
        </div>
      )}
    </UserContentTab>
  );
}

export default UserShares;
