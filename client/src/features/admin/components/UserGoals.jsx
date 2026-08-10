import { useParams } from "react-router-dom";

import { useUserGoals } from "../hooks/useUserGoals";
import UserGoalCard from "./UserGoalCard";

function UserGoals() {
  const { id } = useParams();

  const {
    data: goals = [],
    isLoading,
    isError,
  } = useUserGoals(id);

  if (isLoading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          Loading goals...
        </p>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
        <p className="text-red-600">
          Failed to load goals.
        </p>
      </div>
    );
  }

  if (!goals.length) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          No goals found.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {goals.map((goal) => (
        <UserGoalCard
          key={goal._id}
          goal={goal}
        />
      ))}
    </div>
  );
}

export default UserGoals;