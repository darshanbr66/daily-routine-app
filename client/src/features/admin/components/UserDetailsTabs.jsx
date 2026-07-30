function UserDetailsTabs({ activeTab, onTabChange }) {
  const tabs = [
    "Profile",
    "Tasks",
    "Habits",
    "Goals",
    "Calendar",
    "Notes",
    "Routines",
  ];

  return (
    <div className="flex flex-wrap gap-2 rounded-xl border bg-white p-3">
      {tabs.map((tab) => (
        <button
          key={tab}
          onClick={() => onTabChange(tab)}
          className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
            activeTab === tab
              ? "bg-slate-900 text-white"
              : "bg-slate-100 text-slate-700 hover:bg-slate-200"
          }`}
        >
          {tab}
        </button>
      ))}
    </div>
  );
}

export default UserDetailsTabs;