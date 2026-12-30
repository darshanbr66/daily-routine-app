import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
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
import UserShares from "../components/UserShares";
import UserSavings from "../components/UserSavings";
import UserSplit from "../components/UserSplit";
import UserOverview from "../components/UserOverview";
import UserActions from "../components/UserActions";
import UserSessions from "../components/UserSessions";

import { useUser } from "../hooks/useUser";
import { TABS } from "../lib/userTabs";

function UserDetailsPage() {
  const { id } = useParams();
  const navigate = useNavigate();

  // In the address, so reload and Back keep the tab
  const [searchParams, setSearchParams] =
    useSearchParams();
  const tab = searchParams.get("tab");
  const activeTab = TABS.includes(tab) ? tab : TABS[0];
  const setActiveTab = (next) =>
    setSearchParams(
      next === TABS[0] ? {} : { tab: next },
      { replace: true }
    );

  const {
    data: user,
    isLoading,
    isError,
    error,
  } = useUser(id);

  if (isLoading) {
    return <UsersSkeleton />;
  }

  if (isError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-8 text-center">
        <h2 className="text-lg font-semibold text-red-700">
          {error?.response?.status === 404
            ? "This user doesn't exist."
            : "Failed to load user."}
        </h2>

        <p className="mt-2 text-red-600">
          Please try again later.
        </p>
      </div>
    );
  }

  return (
    // key: another user starts without this one's data
    <div key={id} className="space-y-6">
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
        <>
          <UserDetailsCard user={user} />

          <UserOverview userId={id} />

          <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-900">
              Account
            </h2>

            <UserActions user={user} />

            <Link
              to={`/dashboard/admin/audit?user=${id}`}
              className="inline-block text-sm font-medium text-indigo-600 hover:underline"
            >
              What administrators did with this account
            </Link>
          </section>

          <UserSessions userId={id} />
        </>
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

      {/* Shared */}
      {activeTab === "Shared" && (
        <UserShares />
      )}

      {/* Savings */}
      {activeTab === "Savings" && (
        <UserSavings />
      )}

      {/* Split & Settle */}
      {activeTab === "Split & Settle" && (
        <UserSplit />
      )}
    </div>
  );
}

export default UserDetailsPage;