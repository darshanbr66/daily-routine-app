function UserHabitCard({ habit }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start gap-4">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-2xl">
          {habit.icon || "🔄"}
        </div>

        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-semibold text-slate-900">
            {habit.title}
          </h3>

          {habit.description && (
            <p className="mt-1 text-sm text-slate-600">
              {habit.description}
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
            {habit.category || "-"}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Frequency
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {habit.frequency || "-"}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Current Streak
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {habit.currentStreak ?? 0}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Best Streak
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {habit.bestStreak ?? 0}
          </p>
        </div>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Reminder
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {habit.reminderTime || "Not set"}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Created
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {new Date(
              habit.createdAt
            ).toLocaleDateString()}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Completed
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {habit.completions === 1
              ? "1 time"
              : `${habit.completions ?? 0} times`}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Last Completed
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {habit.doneToday
              ? "Today"
              : habit.lastCompletedAt
                ? new Date(
                    habit.lastCompletedAt
                  ).toLocaleDateString()
                : "Never"}
          </p>
        </div>
      </div>
    </div>
  );
}

export default UserHabitCard;