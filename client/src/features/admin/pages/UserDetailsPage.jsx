import { useState } from "react";
import {
  useNavigate,
  useParams,
} from "react-router-dom";
import { ArrowLeft } from "lucide-react";

import UserDetailsCard from "../components/UserDetailsCard";
import UsersSkeleton from "../components/UsersSkeleton";
import UserTasks from "../components/UserTasks";
import UserDetailsTabs from "../components/UserDetailsTabs";
import UserHabits from "../components/UserHabits";
import UserGoals from "../components/UserGoals";
import UserEvents from "../components/UserEvents";
import UserNotes from "../components/UserNotes";
import UserRoutines from "../components/UserRoutines";

import { useUser } from "../hooks/useUser";

function UserDetailsPage() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] =
    useState("Profile");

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
      {/* Back to Users */}
      <button
        type="button"
        onClick={() =>
          navigate("/dashboard/admin/users")
        }
        className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50"
      >
        <ArrowLeft
          size={16}
          aria-hidden="true"
        />

        Back to Users
      </button>

      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold text-slate-900">
          User Details
        </h1>

        <p className="mt-2 text-slate-600">
          View detailed information about this user.
        </p>
      </div>

      {/* Tabs */}
      <UserDetailsTabs
        activeTab={activeTab}
        onTabChange={setActiveTab}
      />

      {/* Profile */}
      {activeTab === "Profile" && (
        <UserDetailsCard user={user} />
      )}

      {/* Tasks */}
      {activeTab === "Tasks" && (
        <UserTasks />
      )}

      {/* Habits */}
      {activeTab === "Habits" && (
        <UserHabits />
      )}

      {/* Goals */}
      {activeTab === "Goals" && (
        <UserGoals />
      )}

      {/* Calendar */}
      {activeTab === "Calendar" && (
        <UserEvents />
      )}

      {/* Notes */}
      {activeTab === "Notes" && (
        <UserNotes />
      )}

      {/* Routines */}
      {activeTab === "Routines" && (
        <UserRoutines />
      )}
    </div>
  );
}

export default UserDetailsPage;