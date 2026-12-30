import { RotateCcw } from "lucide-react";

import SearchField from "./SearchField";

function UsersToolbar({
  search,
  setSearch,
  role,
  setRole,
  status,
  setStatus,
  sort,
  setSort,
  onRefresh,
  isRefreshing,
}) {
  return (
    <div className="flex flex-col gap-4 rounded-2xl border bg-white p-4 shadow-sm lg:flex-row lg:items-center lg:justify-between">
      {/* Search */}

      <SearchField
        label="Search users"
        value={search}
        onChange={setSearch}
      />

      {/* Filters */}

      <div className="flex flex-wrap gap-3">
        <select
          aria-label="Role"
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
          aria-label="Status"
          value={status}
          onChange={(e) =>
            setStatus(e.target.value)
          }
          className="rounded-lg border border-slate-300 px-3 py-2"
        >
          <option value="all">All Status</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
          <option value="blocked">Blocked</option>
        </select>

        <select
          aria-label="Sort"
          value={sort}
          onChange={(e) =>
            setSort(e.target.value)
          }
          className="rounded-lg border border-slate-300 px-3 py-2"
        >
          <option value="newest">Newest First</option>
          <option value="oldest">Oldest First</option>
          <option value="name">Name</option>
          <option value="email">Email</option>
        </select>

        <button
          type="button"
          onClick={onRefresh}
          disabled={isRefreshing}
          className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-white transition hover:bg-indigo-700 disabled:opacity-60"
        >
          <RotateCcw
            className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`}
          />
          Refresh
        </button>
      </div>
    </div>
  );
}

export default UsersToolbar;