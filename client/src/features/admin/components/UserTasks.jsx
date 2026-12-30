import { useUserTasks } from "../hooks/useUserTasks";
import UserContentTab from "./UserContentTab";
import UserTaskCard from "./UserTaskCard";

/** Totals over every page, from the server. */
function TaskSummary({ summary }) {
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <p className="text-sm font-medium text-slate-500">Total Tasks</p>
        <p className="mt-2 text-2xl font-bold text-slate-900">{summary.total}</p>
      </div>

      <div className="rounded-2xl border border-green-200 bg-green-50 p-5">
        <p className="text-sm font-medium text-green-700">Completed</p>
        <p className="mt-2 text-2xl font-bold text-green-800">{summary.completed}</p>
      </div>

      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
        <p className="text-sm font-medium text-amber-700">Pending</p>
        <p className="mt-2 text-2xl font-bold text-amber-800">{summary.pending}</p>
      </div>
    </div>
  );
}

function UserTasks() {
  return (
    <UserContentTab name="tasks" useContent={useUserTasks}>
      {({ items, summary }) => (
        <>
          {summary && <TaskSummary summary={summary} />}
          <div className="space-y-4">
            {items.map((task) => (
              <UserTaskCard key={task._id} task={task} />
            ))}
          </div>
        </>
      )}
    </UserContentTab>
  );
}

export default UserTasks;
