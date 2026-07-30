import UserTable from "../components/UserTable";
import UsersSkeleton from "../components/UsersSkeleton";
import { useMemo, useState } from "react";
import UsersToolbar from "../components/UsersToolbar";

import { useUsers } from "../hooks/useUsers";

function UsersPage() {
  const {
    data: users,
    isLoading,
    isError,
  } = useUsers();
  const [search, setSearch] = useState("");
  const [role, setRole] = useState("all");
  const [status, setStatus] = useState("all");

  const filteredUsers = useMemo(() => {
    if (!users) return [];

    return users.filter((user) => {
        const fullName =
        `${user.firstName} ${user.lastName}`.toLowerCase();

        const matchesSearch =
        fullName.includes(search.toLowerCase()) ||
        user.email
            .toLowerCase()
            .includes(search.toLowerCase());

        const matchesRole =
        role === "all" || user.role === role;

        const matchesStatus =
        status === "all" ||
        user.status === status;

        return (
        matchesSearch &&
        matchesRole &&
        matchesStatus
        );
    });
    }, [users, search, role, status]);

  if (isLoading) {
    return <UsersSkeleton />;
  }

  if (isError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-8 text-center">
        <h2 className="text-lg font-semibold text-red-700">
          Failed to load users.
        </h2>

        <p className="mt-2 text-red-600">
          Please try again later.
        </p>
      </div>
    );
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
        search={search}
        setSearch={setSearch}
        role={role}
        setRole={setRole}
        status={status}
        setStatus={setStatus}
        onRefresh={() => window.location.reload()}
      />

        <UserTable users={filteredUsers} />

      {/* Users Table */}

    </div>
  );
}

export default UsersPage;