import { useUserEvents } from "../hooks/useUserEvents";
import UserContentTab from "./UserContentTab";
import UserEventCard from "./UserEventCard";

const DEFAULTS = { search: "", when: "upcoming", type: "all" };
const FILTERS = [
  {
    name: "when",
    label: "Dates",
    options: [
      ["upcoming", "Upcoming"],
      ["past", "Past"],
      ["all", "All Dates"],
    ],
  },
  {
    name: "type",
    label: "Type",
    options: [
      ["all", "All Types"],
      ["personal", "Personal"],
      ["work", "Work"],
      ["meeting", "Meeting"],
      ["reminder", "Reminder"],
      ["task", "Task"],
      ["habit", "Habit"],
      ["goal", "Goal"],
    ],
  },
];

function UserEvents() {
  return (
    <UserContentTab
      name="calendar events"
      useContent={useUserEvents}
      defaults={DEFAULTS}
      searchLabel="Search events"
      filters={FILTERS}
      emptyMessage="No upcoming calendar events."
    >
      {({ items }) => (
        <div className="space-y-4">
          {items.map((event) => (
            <UserEventCard key={event._id} event={event} />
          ))}
        </div>
      )}
    </UserContentTab>
  );
}

export default UserEvents;
