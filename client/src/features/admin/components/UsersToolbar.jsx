import { Search, RotateCcw } from "lucide-react";

function UsersToolbar({
  search,
  setSearch,
  role,
  setRole,
  status,
  setStatus,
  onRefresh,
}) {
  return (
    <div className="flex flex-col gap-4 rounded-2xl border bg-white p-4 shadow-sm lg:flex-row lg:items-center lg:justify-between">
      {/* Search */}

      <div className="relative w-full lg:max-w-sm">
        <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />

        <input
          type="text"
          placeholder="Search users..."
          value={search}
          onChange={(e) =>
            setSearch(e.target.value)
          }
          className="w-full rounded-lg border border-slate-300 py-2 pl-10 pr-3 outline-none transition focus:border-indigo-500"
        />
      </div>

      {/* Filters */}

      <div className="flex flex-wrap gap-3">
        <select
          value={role}
          onChange={(e) =>
            setRole(e.target.value)
          }
          className="rounded-lg border border-slate-300 px-3 py-2"
        >
          <option value="all">All Roles</option>
          <option value="admin">Admin</option>
          <option value="user">User</option>
        </select>

        <select
          value={status}
          onChange={(e) =>
            setStatus(e.target.value)
          }
          className="rounded-lg border border-slate-300 px-3 py-2"
        >
          <option value="all">All Status</option>
          <option value="active">Active</option>
          <option value="blocked">Blocked</option>
        </select>

        <button
          onClick={onRefresh}
          className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-white transition hover:bg-indigo-700"
        >
          <RotateCcw className="h-4 w-4" />
          Refresh
        </button>
      </div>
    </div>
  );
}

export default UsersToolbar;