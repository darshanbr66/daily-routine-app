import Pagination from "../components/Pagination";
import UserTable from "../components/UserTable";
import UsersSkeleton from "../components/UsersSkeleton";
import UsersToolbar from "../components/UsersToolbar";

import { useListParams } from "../hooks/useListParams";
import { useUsers } from "../hooks/useUsers";
import { toQuery } from "../lib/listParams";

const DEFAULTS = {
  search: "",
  role: "all",
  status: "all",
  sort: "newest",
};

function UsersPage() {
  const [params, change] = useListParams(DEFAULTS);
  const {
    data,
    isLoading,
    isError,
    isFetching,
    isPlaceholderData,
    refetch,
  } = useUsers(toQuery(params));

  if (isLoading) {
    return <UsersSkeleton />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}

      <div>
        <h1 className="text-3xl font-bold text-slate-900">
          User Management
        </h1>

        <p className="mt-2 text-slate-600">
          View and manage all registered users.
        </p>
      </div>

      <UsersToolbar
        search={params.search}
        setSearch={(search) => change({ search })}
        role={params.role}
        setRole={(role) => change({ role })}
        status={params.status}
        setStatus={(status) => change({ status })}
        sort={params.sort}
        setSort={(sort) => change({ sort })}
        onRefresh={() => refetch()}
        isRefreshing={isFetching}
      />

      {/* Users Table */}

      {isError ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-8 text-center">
          <h2 className="text-lg font-semibold text-red-700">
            Failed to load users.
          </h2>

          <p className="mt-2 text-red-600">
            Please try again later.
          </p>
        </div>
      ) : (
        <UserTable users={data.items} />
      )}

      <Pagination
        pagination={data?.pagination}
        disabled={isPlaceholderData}
        onPageChange={(page) => change({ page })}
      />
    </div>
  );
}

export default UsersPage;
