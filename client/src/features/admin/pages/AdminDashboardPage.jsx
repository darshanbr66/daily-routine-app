import AdminStatsGrid from "../components/AdminStatsGrid";
import RegistrationsTable from "../components/RegistrationsTable";
import UsersSkeleton from "../components/UsersSkeleton";

import { useAdminDashboard } from "../hooks/useAdminDashboard";

function AdminDashboardPage() {
  const {
    data: stats,
    isLoading,
    isError,
  } = useAdminDashboard();

  if (isLoading) {
    return <UsersSkeleton />;
  }

  if (isError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-8 text-center">
        <h2 className="text-lg font-semibold text-red-700">
          Failed to load admin dashboard.
        </h2>

        <p className="mt-2 text-red-600">
          Please try again later.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-slate-900">
          Admin Dashboard
        </h1>

        <p className="mt-2 text-slate-600">
          Monitor users and manage the Daily Routine application.
        </p>
      </div>

      <AdminStatsGrid stats={stats} />

      {stats.registrations && (
        <RegistrationsTable months={stats.registrations.months} />
      )}
    </div>
  );
}

export default AdminDashboardPage;