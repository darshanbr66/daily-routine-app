function UserEventCard({ event }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-semibold text-slate-900">
            {event.title}
          </h3>

          {event.description && (
            <p className="mt-1 text-sm text-slate-600">
              {event.description}
            </p>
          )}
        </div>

        <span
          className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium capitalize ${
            event.isCompleted
              ? "bg-green-100 text-green-700"
              : "bg-slate-100 text-slate-700"
          }`}
        >
          {event.isCompleted
            ? "Completed"
            : "Pending"}
        </span>
      </div>

      <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Date
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {event.date
              ? new Date(
                  event.date
                ).toLocaleDateString()
              : "-"}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Time
          </p>

          <p className="mt-1 font-medium text-slate-900">
            {event.startTime || "-"}
            {event.endTime
              ? ` - ${event.endTime}`
              : ""}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Type
          </p>

          <p className="mt-1 font-medium capitalize text-slate-900">
            {event.type || "-"}
          </p>
        </div>

        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Priority
          </p>

          <p className="mt-1 font-medium capitalize text-slate-900">
            {event.priority || "-"}
          </p>
        </div>
      </div>
    </div>
  );
}

export default UserEventCard;