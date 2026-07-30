import { useState } from "react";
import { useParams } from "react-router-dom";

import UserDetailsCard from "../components/UserDetailsCard";
import UsersSkeleton from "../components/UsersSkeleton";
import UserTasks from "../components/UserTasks";
import UserDetailsTabs from "../components/UserDetailsTabs";

import { useUser } from "../hooks/useUser";

function UserDetailsPage() {
  const { id } = useParams();
  const [activeTab, setActiveTab] = useState("Profile");

  const {
    data: user,
    isLoading,
    isError,
  } = useUser(id);

  if (isLoading) {
    return <UsersSkeleton />;
  }

  if (isError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-8 text-center">
        <h2 className="text-lg font-semibold text-red-700">
          Failed to load user.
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
          User Details
        </h1>

        <p className="mt-2 text-slate-600">
          View detailed information about this user.
        </p>
      </div>

      <UserDetailsTabs
        activeTab={activeTab}
        onTabChange={setActiveTab}
      />

      {activeTab === "Profile" && (
        <UserDetailsCard user={user} />
      )}

      {activeTab === "Tasks" && (
        <UserTasks />
      )}
    </div>
  );
}

export default UserDetailsPage;