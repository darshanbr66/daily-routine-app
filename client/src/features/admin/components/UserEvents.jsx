import { useParams } from "react-router-dom";

import { useUserEvents } from "../hooks/useUserEvents";
import UserEventCard from "./UserEventCard";

function UserEvents() {
  const { id } = useParams();

  const {
    data: events = [],
    isLoading,
    isError,
  } = useUserEvents(id);

  if (isLoading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          Loading calendar events...
        </p>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
        <p className="text-red-600">
          Failed to load calendar events.
        </p>
      </div>
    );
  }

  if (!events.length) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          No calendar events found.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {events.map((event) => (
        <UserEventCard
          key={event._id}
          event={event}
        />
      ))}
    </div>
  );
}

export default UserEvents;