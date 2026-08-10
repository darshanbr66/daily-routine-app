function UserGoalCard({ goal }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start gap-4">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-2xl">
          {goal.icon || "🎯"}
        </div>

        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-semibold text-slate-900">
            {goal.title}
          </h3>

          {goal.description && (
            <p className="mt-1 text-sm text-slate-600">
              {goal.description}
            </p>
          )}
        </div>
      </div>

      <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Category
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {goal.category || "-"}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Priority
          </p>

          <p className="mt-1 font-medium capitalize text-slate-900">
            {goal.priority || "-"}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Status
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {goal.status || "-"}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Progress
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {goal.progress ?? 0}%
          </p>
        </div>
      </div>

      <div className="mt-5">
        <div className="mb-1 flex items-center justify-between">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Progress
          </p>

          <p className="text-sm font-medium text-slate-700">
            {goal.progress ?? 0}%
          </p>
        </div>

        <div className="h-2 overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full rounded-full bg-slate-900 transition-all"
            style={{
              width: `${Math.min(
                Math.max(goal.progress ?? 0, 0),
                100
              )}%`,
            }}
          />
        </div>
      </div>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Target Date
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {goal.targetDate
              ? new Date(
                  goal.targetDate
                ).toLocaleDateString()
              : "-"}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Created
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {goal.createdAt
              ? new Date(
                  goal.createdAt
                ).toLocaleDateString()
              : "-"}
          </p>
        </div>
      </div>
    </div>
  );
}

export default UserGoalCard;