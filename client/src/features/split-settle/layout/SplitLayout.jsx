import { useState } from "react";
import { Link, NavLink, Outlet, useNavigate } from "react-router-dom";
import { FaChartPie, FaHome, FaListUl, FaPlus, FaStream } from "react-icons/fa";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";

import { useGroups } from "../hooks/useSplitGroups";

/**
 * Split & Settle module layout (UI/UX §2.1; Phase 7.2). Below `md` a bottom
 * bar: Home · Groups · ＋ · Insights · Activity, with room left for it at
 * the bottom of the page; from `md` up the same destinations are a
 * segmented control under the page header. DashboardLayout is unchanged.
 */
const ITEMS = [
  { to: "/dashboard/split", label: "Home", icon: FaHome, end: true },
  { to: "/dashboard/split/groups", label: "Groups", icon: FaListUl },
  { to: "/dashboard/split/insights", label: "Insights", icon: FaChartPie },
  { to: "/dashboard/split/activity", label: "Activity", icon: FaStream },
];

function SplitLayout() {
  const [adding, setAdding] = useState(false);
  return (
    <div className="pb-[calc(56px+env(safe-area-inset-bottom))] md:pb-0">
      <nav aria-label="Split & Settle" className="mx-auto mb-4 hidden w-full max-w-3xl md:block">
        <ul className="flex gap-1 rounded-2xl bg-slate-100 p-1">
          {ITEMS.map((item) => (
            <li key={item.to} className="flex-1">
              <NavLink
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `flex min-h-11 items-center justify-center gap-2 rounded-xl text-sm font-medium ${isActive ? "bg-white text-indigo-700 shadow-sm" : "text-slate-600 hover:text-slate-900"}`
                }
              >
                <item.icon aria-hidden="true" /> {item.label}
              </NavLink>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => setAdding(true)} className="flex min-h-11 items-center gap-2 rounded-xl px-4 text-sm font-semibold text-indigo-700 hover:bg-white">
              <FaPlus aria-hidden="true" /> Add expense
            </button>
          </li>
        </ul>
      </nav>

      <Outlet />

      <nav aria-label="Split & Settle" className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
        <ul className="grid h-14 grid-cols-5">
          {ITEMS.slice(0, 2).map((item) => (
            <BarItem key={item.to} item={item} />
          ))}
          <li className="flex items-center justify-center">
            <button type="button" onClick={() => setAdding(true)} aria-label="Add expense" className="flex h-11 w-11 items-center justify-center rounded-full bg-indigo-600 text-white shadow">
              <FaPlus aria-hidden="true" />
            </button>
          </li>
          {ITEMS.slice(2).map((item) => (
            <BarItem key={item.to} item={item} />
          ))}
        </ul>
      </nav>
      <QuickAdd open={adding} onOpenChange={setAdding} />
    </div>
  );
}

function BarItem({ item }) {
  return (
    <li>
      <NavLink
        to={item.to}
        end={item.end}
        className={({ isActive }) => `flex h-14 flex-col items-center justify-center gap-0.5 text-xs ${isActive ? "font-semibold text-indigo-700" : "text-slate-600"}`}
      >
        <item.icon className="h-4 w-4" aria-hidden="true" />
        {item.label}
      </NavLink>
    </li>
  );
}

/** "Add expense" outside a group: choose a group or personal first (§2.1). */
function QuickAdd({ open, onOpenChange }) {
  const navigate = useNavigate();
  const { data: groups } = useGroups();
  const active = (groups || []).filter((g) => g.status === "active" && g.access === "active");
  const go = (to) => {
    onOpenChange(false);
    navigate(to);
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto max-h-[80vh] w-full max-w-lg overflow-y-auto rounded-t-2xl sm:bottom-4 sm:rounded-2xl">
        <SheetHeader>
          <SheetTitle>Add an expense</SheetTitle>
          <SheetDescription>Where does it belong?</SheetDescription>
        </SheetHeader>
        <ul className="space-y-2 px-4 pb-6">
          <li>
            <button type="button" className="flex min-h-12 w-full items-center rounded-xl border border-slate-200 px-4 text-left font-medium" onClick={() => go("/dashboard/split/personal?add=1")}>
              Personal expense (just for me)
            </button>
          </li>
          {active.map((g) => (
            <li key={g.id}>
              <button type="button" className="flex min-h-12 w-full items-center rounded-xl border border-slate-200 px-4 text-left" onClick={() => go(`/dashboard/split/groups/${g.id}?tab=expenses&add=1`)}>
                {g.icon ? `${g.icon} ` : ""}
                {g.name}
              </button>
            </li>
          ))}
          {active.length === 0 && (
            <li className="text-sm text-slate-500">
              No groups yet. <Link to="/dashboard/split/groups" className="font-medium text-indigo-600 underline" onClick={() => onOpenChange(false)}>Create one</Link>
            </li>
          )}
        </ul>
      </SheetContent>
    </Sheet>
  );
}

export default SplitLayout;
