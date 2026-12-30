import { useUserRoutines } from "../hooks/useUserRoutines";
import UserContentTab from "./UserContentTab";
import UserRoutineCard from "./UserRoutineCard";

const DEFAULTS = { search: "", timeOfDay: "all", isActive: "all" };
const FILTERS = [
  {
    name: "timeOfDay",
    label: "Time of day",
    options: [
      ["all", "Any Time"],
      ["morning", "Morning"],
      ["afternoon", "Afternoon"],
      ["evening", "Evening"],
      ["night", "Night"],
      ["custom", "Custom"],
    ],
  },
  {
    name: "isActive",
    label: "Active",
    options: [
      ["all", "Active or Not"],
      ["true", "Active"],
      ["false", "Not Active"],
    ],
  },
];

function UserRoutines() {
  return (
    <UserContentTab
      name="routines"
      useContent={useUserRoutines}
      defaults={DEFAULTS}
      searchLabel="Search routines"
      filters={FILTERS}
    >
      {({ items }) => (
        <div className="space-y-4">
          {items.map((routine) => (
            <UserRoutineCard key={routine._id} routine={routine} />
          ))}
        </div>
      )}
    </UserContentTab>
  );
}

export default UserRoutines;
