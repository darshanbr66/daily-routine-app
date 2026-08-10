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

  const completedTasks = tasks.filter(
    (task) => task.status === "completed"
  );

  const pendingTasks = tasks.filter(
    (task) => task.status !== "completed"
  );

  return (
    <div className="space-y-5">
      {/* Task Summary */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-sm font-medium text-slate-500">
            Total Tasks
          </p>

          <p className="mt-2 text-2xl font-bold text-slate-900">
            {tasks.length}
          </p>
        </div>

        <div className="rounded-2xl border border-green-200 bg-green-50 p-5">
          <p className="text-sm font-medium text-green-700">
            Completed
          </p>

          <p className="mt-2 text-2xl font-bold text-green-800">
            {completedTasks.length}
          </p>
        </div>

        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
          <p className="text-sm font-medium text-amber-700">
            Pending
          </p>

          <p className="mt-2 text-2xl font-bold text-amber-800">
            {pendingTasks.length}
          </p>
        </div>
      </div>

      {/* Tasks */}
      <div className="space-y-4">
        {tasks.map((task) => (
          <UserTaskCard
            key={task._id}
            task={task}
          />
        ))}
      </div>
    </div>
  );
}

export default UserTasks;