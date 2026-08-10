import { useParams } from "react-router-dom";

import { useUserRoutines } from "../hooks/useUserRoutines";
import UserRoutineCard from "./UserRoutineCard";

function UserRoutines() {
  const { id } = useParams();

  const {
    data: routines = [],
    isLoading,
    isError,
  } = useUserRoutines(id);

  if (isLoading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          Loading routines...
        </p>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
        <p className="text-red-600">
          Failed to load routines.
        </p>
      </div>
    );
  }

  if (!routines.length) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          No routines found.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {routines.map((routine) => (
        <UserRoutineCard
          key={routine._id}
          routine={routine}
        />
      ))}
    </div>
  );
}

export default UserRoutines;