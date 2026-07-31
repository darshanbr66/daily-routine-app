import {
  Users,
  UserCheck,
  UserX,
  ShieldCheck,
} from "lucide-react";
import { useNavigate } from "react-router-dom";

function AdminStatsGrid({ stats }) {

  const navigate = useNavigate();

  const cards = [
    {
        title: "Total Users",
        value: stats.totalUsers,
        icon: Users,
        iconBg: "bg-blue-100",
        iconColor: "text-blue-600",
        onClick: () => navigate("/dashboard/admin/users"),
    },
    {
        title: "Active Users",
        value: stats.activeUsers,
        icon: UserCheck,
        iconBg: "bg-green-100",
        iconColor: "text-green-600",
    },
    {
        title: "Blocked Users",
        value: stats.blockedUsers,
        icon: UserX,
        iconBg: "bg-red-100",
        iconColor: "text-red-600",
    },
    {
        title: "Administrators",
        value: stats.admins,
        icon: ShieldCheck,
        iconBg: "bg-purple-100",
        iconColor: "text-purple-600",
    },
    ];

  return (
    <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => {
        const Icon = card.icon;

        return (
          <div
            key={card.title}
            onClick={card.onClick}
            className={`rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition-all duration-200 ${
                card.onClick
                ? "cursor-pointer hover:-translate-y-1 hover:border-indigo-300 hover:shadow-lg"
                : ""
          }`}
            >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-slate-500">
                  {card.title}
                </p>

                <h2 className="mt-2 text-3xl font-bold text-slate-900">
                  {card.value}
                </h2>
              </div>

              <div
                className={`rounded-xl p-3 ${card.iconBg}`}
              >
                <Icon
                  className={`h-6 w-6 ${card.iconColor}`}
                />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default AdminStatsGrid;