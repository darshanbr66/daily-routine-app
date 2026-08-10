function UserTaskCard({ task }) {
  const isCompleted =
    task.status === "completed";

  const isOverdue =
    !isCompleted &&
    task.dueDate &&
    new Date(task.dueDate) < new Date();

  const formattedStatus =
    task.status
      ?.replace(/-/g, " ")
      ?.replace(/\b\w/g, (char) =>
        char.toUpperCase()
      ) || "Unknown";

  const formattedPriority =
    task.priority
      ?.replace(/-/g, " ")
      ?.replace(/\b\w/g, (char) =>
        char.toUpperCase()
      ) || "Unknown";

  const priorityStyles = {
    high: "bg-red-100 text-red-700",
    medium: "bg-amber-100 text-amber-700",
    low: "bg-blue-100 text-blue-700",
  };

  const statusStyles = {
    completed:
      "bg-green-100 text-green-700",
    todo:
      "bg-slate-100 text-slate-700",
    "in-progress":
      "bg-blue-100 text-blue-700",
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition-shadow hover:shadow-md">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-semibold text-slate-900">
            {task.title}
          </h3>

          {task.description && (
            <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-600">
              {task.description}
            </p>
          )}
        </div>

        {/* Badges */}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              statusStyles[task.status] ||
              "bg-slate-100 text-slate-700"
            }`}
          >
            {isCompleted ? "✓ " : ""}
            {formattedStatus}
          </span>

          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              priorityStyles[task.priority] ||
              "bg-slate-100 text-slate-700"
            }`}
          >
            {formattedPriority}
          </span>

          {isOverdue && (
            <span className="rounded-full bg-red-100 px-3 py-1 text-xs font-semibold text-red-700">
              ⚠ Overdue
            </span>
          )}
        </div>
      </div>

      {/* Task Information */}
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* Status */}
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Status
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {formattedStatus}
          </p>
        </div>

        {/* Priority */}
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Priority
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {formattedPriority}
          </p>
        </div>

        {/* Due Date */}
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Due Date
          </p>

          <p
            className={`mt-1 font-medium ${
              isOverdue
                ? "text-red-600"
                : "text-slate-900"
            }`}
          >
            {task.dueDate
              ? new Date(
                  task.dueDate
                ).toLocaleDateString()
              : "-"}
          </p>
        </div>

        {/* Created */}
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Created
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {task.createdAt
              ? new Date(
                  task.createdAt
                ).toLocaleDateString()
              : "-"}
          </p>
        </div>
      </div>

      {/* Completion Information */}
      {isCompleted && task.completedAt && (
        <div className="mt-5 rounded-xl bg-green-50 px-4 py-3">
          <p className="text-sm text-green-800">
            <span className="font-semibold">
              Completed:
            </span>{" "}
            {new Date(
              task.completedAt
            ).toLocaleDateString()}
          </p>
        </div>
      )}

      {/* Updated */}
      {task.updatedAt && (
        <div className="mt-5 border-t border-slate-100 pt-4">
          <p className="text-xs text-slate-500">
            Last updated{" "}
            <span className="font-medium text-slate-600">
              {new Date(
                task.updatedAt
              ).toLocaleDateString()}
            </span>
          </p>
        </div>
      )}
    </div>
  );
}

export default UserTaskCard;