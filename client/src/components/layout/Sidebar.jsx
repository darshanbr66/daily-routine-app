import { NavLink } from "react-router-dom";
import { FaUserShield } from "react-icons/fa";
import { useSelector } from "react-redux";
import {
  FaHome,
  FaTasks,
  FaCalendarAlt,
  FaCheckCircle,
  FaBullseye,
  FaStickyNote,
  FaCog,
  FaSyncAlt,
  FaShareAlt,
  FaUsers,
  FaPiggyBank,
} from "react-icons/fa";

import {
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";

import { useSidebar } from "@/context/SidebarContext";
import { isSplitSettleEnabled } from "@/features/split-settle/lib/flags";

export const navigation = [
  {
    name: "Dashboard",
    path: "/dashboard",
    icon: FaHome,
  },
  {
    name: "Tasks",
    path: "/dashboard/tasks",
    icon: FaTasks,
  },
  {
    name: "Habits",
    path: "/dashboard/habits",
    icon: FaCheckCircle,
  },
  {
    name: "Routines",
    path: "/dashboard/routines",
    icon: FaSyncAlt,
  },
  {
    name: "Calendar",
    path: "/dashboard/calendar",
    icon: FaCalendarAlt,
  },
  {
    name: "Goals",
    path: "/dashboard/goals",
    icon: FaBullseye,
  },
  {
    name: "Notes",
    path: "/dashboard/notes",
    icon: FaStickyNote,
  },
  {
    name: "Shared",
    path: "/dashboard/shared",
    icon: FaShareAlt,
  },
  // Split & Settle: only while VITE_SPLIT_SETTLE_ENABLED=true
  ...(isSplitSettleEnabled()
    ? [
        {
          name: "Split & Settle",
          path: "/dashboard/split",
          icon: FaUsers,
        },
      ]
    : []),
  {
    name: "Savings",
    path: "/dashboard/savings",
    icon: FaPiggyBank,
  },
  {
    name: "Settings",
    path: "/dashboard/settings",
    icon: FaCog,
  },
  {
    name: "Admin",
    path: "/dashboard/admin",
    icon: FaUserShield,
  },
];

function Sidebar() {
  const { collapsed, toggleSidebar } =
    useSidebar();
  const { user } = useSelector(
    (state) => state.auth
  );

  return (
    <aside
      className={`sticky top-0 hidden h-screen flex-shrink-0 overflow-hidden border-r bg-white shadow-lg transition-all duration-300 ease-in-out md:flex md:flex-col ${
        collapsed ? "w-20" : "w-64"
      }`}
    >
      {/* Header */}

      <div className="border-b">
        {!collapsed ? (
          <div className="flex items-center justify-between px-5 py-3">
            <div className="flex items-center gap-3 overflow-hidden">
              <img
                src="/logo-icon.png"
                alt="Daily Routine"
                className="h-11 w-11 shrink-0 object-contain"
              />

              <div className="overflow-hidden whitespace-nowrap transition-all duration-300">
                <h1 className="text-lg font-bold text-indigo-600">
                  Daily Routine
                </h1>

                <p className="text-xs text-gray-500">
                  Plan • Track • Achieve
                </p>
              </div>
            </div>

            <button
              onClick={toggleSidebar}
              title="Collapse Sidebar"
              className="rounded-lg p-2 text-slate-500 transition hover:bg-slate-100 hover:text-indigo-600"
            >
              <PanelLeftClose className="h-5 w-5" />
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 py-3">
            <img
              src="/logo-icon.png"
              alt="Daily Routine"
              className="h-9 w-9 object-contain"
            />

            <button
              onClick={toggleSidebar}
              title="Expand Sidebar"
              className="rounded-lg p-2 text-slate-500 transition hover:bg-slate-100 hover:text-indigo-600"
            >
              <PanelLeftOpen className="h-5 w-5" />
            </button>
          </div>
        )}
      </div>

      {/* Navigation */}

      <nav className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-3 [scrollbar-width:none]">
        {navigation
          .filter((item) => {
            if (
              item.name === "Admin" &&
              user?.role !== "admin"
            ) {
              return false;
            }

            return true;
          })
          .map((item) => {
            const Icon = item.icon;

            return (
              <NavLink
                key={item.name}
                to={item.path}
                end={item.path === "/dashboard"}
                title={collapsed ? item.name : ""}
                className={({ isActive }) =>
                  `flex max-h-11 min-h-7 flex-1 items-center rounded-lg transition-all duration-300 ${
                    collapsed
                      ? "justify-center px-3"
                      : "px-4"
                  } ${
                    isActive
                      ? "bg-indigo-600 text-white shadow-md"
                      : "text-gray-700 hover:bg-gray-100 hover:text-indigo-600"
                  }`
                }
              >
                <Icon className="h-5 w-5 shrink-0" />

                <span
                  className={`overflow-hidden whitespace-nowrap transition-all duration-300 ${
                    collapsed
                      ? "ml-0 w-0 opacity-0"
                      : "ml-3 w-auto opacity-100"
                  }`}
                >
                  {item.name}
                </span>
              </NavLink>
            );
          })}
      </nav>

      
    </aside>
  );
}

export default Sidebar;