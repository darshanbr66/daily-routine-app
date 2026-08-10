import { useParams } from "react-router-dom";

import { useUserHabits } from "../hooks/useUserHabits";
import UserHabitCard from "./UserHabitCard";

function UserHabits() {
  const { id } = useParams();

  const {
    data: habits = [],
    isLoading,
    isError,
  } = useUserHabits(id);

  if (isLoading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          Loading habits...
        </p>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
        <p className="text-red-600">
          Failed to load habits.
        </p>
      </div>
    );
  }

  if (!habits.length) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          No habits found.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {habits.map((habit) => (
        <UserHabitCard
          key={habit._id}
          habit={habit}
        />
      ))}
    </div>
  );
}

export default UserHabits;