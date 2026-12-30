import { NavLink, Outlet } from "react-router-dom";

const SECTIONS = [
  { name: "Dashboard", path: "/dashboard/admin", end: true },
  { name: "Users", path: "/dashboard/admin/users" },
  { name: "Announcements", path: "/dashboard/admin/announcements" },
  { name: "Audit Log", path: "/dashboard/admin/audit" },
];

/** contain: a wide table scrolls in its card instead of widening the page. */
function AdminLayout() {
  return (
    <div className="space-y-6 [contain:inline-size]">
      <nav
        aria-label="Admin"
        className="flex flex-wrap gap-2 rounded-xl border bg-white p-3"
      >
        {SECTIONS.map(({ name, path, end }) => (
          <NavLink
            key={path}
            to={path}
            end={end}
            className={({ isActive }) =>
              `rounded-lg px-4 py-2 text-sm font-medium transition ${
                isActive
                  ? "bg-indigo-600 text-white"
                  : "text-slate-700 hover:bg-slate-100 hover:text-indigo-600"
              }`
            }
          >
            {name}
          </NavLink>
        ))}
      </nav>

      <Outlet />
    </div>
  );
}

export default AdminLayout;
