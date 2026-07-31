import { useParams } from "react-router-dom";

import { useUserTasks } from "../hooks/useUserTasks";
import UserTaskCard from "./UserTaskCard";

function UserTasks() {
  const { id } = useParams();

  const {
    data: tasks = [],
    isLoading,
    isError,
  } = useUserTasks(id);

  if (isLoading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          Loading tasks...
        </p>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
        <p className="text-red-600">
          Failed to load tasks.
        </p>
      </div>
    );
  }

  if (!tasks.length) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-slate-500">
          No tasks found.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {tasks.map((task) => (
        <UserTaskCard
          key={task._id}
          task={task}
        />
      ))}
    </div>
  );
}

export default UserTasks;