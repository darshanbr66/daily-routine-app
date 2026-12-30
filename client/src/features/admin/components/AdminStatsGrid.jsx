import {
  Users,
  UserCheck,
  UserPlus,
  UserX,
  ShieldCheck,
} from "lucide-react";
import { Link } from "react-router-dom";

const USERS = "/dashboard/admin/users";

function AdminStatsGrid({ stats }) {

  const cards = [
    {
        title: "Total Users",
        value: stats.totalUsers,
        icon: Users,
        iconBg: "bg-blue-100",
        iconColor: "text-blue-600",
        to: USERS,
    },
    {
        title: "Active Users",
        value: stats.activeUsers,
        icon: UserCheck,
        iconBg: "bg-green-100",
        iconColor: "text-green-600",
        to: `${USERS}?status=active`,
    },
    {
        title: "Blocked Users",
        value: stats.blockedUsers,
        icon: UserX,
        iconBg: "bg-red-100",
        iconColor: "text-red-600",
        to: `${USERS}?status=blocked`,
    },
    {
        title: "Administrators",
        value: stats.admins,
        icon: ShieldCheck,
        iconBg: "bg-purple-100",
        iconColor: "text-purple-600",
        to: `${USERS}?role=admin`,
    },
    // Missing while the API is older than this page
    ...(stats.registrations
      ? [
          {
            title: "New in 30 Days",
            value: stats.registrations.last30Days,
            note: `${stats.registrations.previous30Days} in the 30 days before`,
            icon: UserPlus,
            iconBg: "bg-indigo-100",
            iconColor: "text-indigo-600",
            to: USERS,
          },
        ]
      : []),
    ];

  return (
    <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => {
        const Icon = card.icon;

        return (
          <Link
            key={card.title}
            to={card.to}
            className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition-all duration-200 hover:-translate-y-1 hover:border-indigo-300 hover:shadow-lg"
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-slate-500">
                  {card.title}
                </p>

                <h2 className="mt-2 text-3xl font-bold text-slate-900">
                  {card.value}
                </h2>

                {card.note && (
                  <p className="mt-1 text-xs text-slate-500">
                    {card.note}
                  </p>
                )}
              </div>

              <div
                className={`rounded-xl p-3 ${card.iconBg}`}
              >
                <Icon
                  className={`h-6 w-6 ${card.iconColor}`}
                />
              </div>
            </div>
          </Link>
        );
      })}
    </div>
  );
}

export default AdminStatsGrid;