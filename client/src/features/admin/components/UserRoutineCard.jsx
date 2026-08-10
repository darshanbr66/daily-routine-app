function UserRoutineCard({ routine }) {
  return (
    <div
      className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
      style={{
        borderTopColor:
          routine.color || "#e2e8f0",
        borderTopWidth: "4px",
      }}
    >
      <div className="p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-sm font-semibold text-slate-700">
              {routine.icon || "↻"}
            </div>

            <div className="min-w-0">
              <h3 className="text-lg font-semibold text-slate-900">
                {routine.name || "Unnamed Routine"}
              </h3>

              {routine.description && (
                <p className="mt-1 text-sm text-slate-600">
                  {routine.description}
                </p>
              )}
            </div>
          </div>

          <span
            className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${
              routine.isActive
                ? "bg-green-100 text-green-700"
                : "bg-slate-100 text-slate-600"
            }`}
          >
            {routine.isActive
              ? "Active"
              : "Inactive"}
          </span>
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Time of Day
            </p>

            <p className="mt-1 font-medium capitalize text-slate-900">
              {routine.timeOfDay || "-"}
            </p>
          </div>

          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Repeat Days
            </p>

            <p className="mt-1 font-medium capitalize text-slate-900">
              {routine.repeatDays?.length
                ? routine.repeatDays.join(", ")
                : "No repeat days"}
            </p>
          </div>

          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Items
            </p>

            <p className="mt-1 font-medium text-slate-900">
              {routine.items?.length ?? 0}
            </p>
          </div>
        </div>

        <div className="mt-5 border-t border-slate-100 pt-4">
          <div className="grid gap-3 text-xs text-slate-500 sm:grid-cols-2">
            <div>
              <span className="font-medium text-slate-600">
                Created:
              </span>{" "}
              {routine.createdAt
                ? new Date(
                    routine.createdAt
                  ).toLocaleDateString()
                : "-"}
            </div>

            <div>
              <span className="font-medium text-slate-600">
                Updated:
              </span>{" "}
              {routine.updatedAt
                ? new Date(
                    routine.updatedAt
                  ).toLocaleDateString()
                : "-"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default UserRoutineCard;