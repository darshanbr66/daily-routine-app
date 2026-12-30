import { useUserEvents } from "../hooks/useUserEvents";
import UserContentTab from "./UserContentTab";
import UserEventCard from "./UserEventCard";

function UserEvents() {
  return (
    <UserContentTab name="calendar events" useContent={useUserEvents}>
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
