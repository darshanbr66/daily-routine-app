function UserTaskCard({ task }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start justify-between">
        <div className="flex-1">
          <h3 className="text-lg font-semibold text-slate-900">
            {task.title}
          </h3>

          {task.description && (
            <p className="mt-2 text-sm text-slate-600">
              {task.description}
            </p>
          )}
        </div>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Status
          </p>

          <p className="mt-1 font-medium capitalize text-slate-900">
            {task.status}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Priority
          </p>

          <p className="mt-1 font-medium capitalize text-slate-900">
            {task.priority}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Due Date
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {task.dueDate
              ? new Date(task.dueDate).toLocaleDateString()
              : "-"}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Created
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {new Date(task.createdAt).toLocaleDateString()}
          </p>
        </div>
      </div>
    </div>
  );
}

export default UserTaskCard;