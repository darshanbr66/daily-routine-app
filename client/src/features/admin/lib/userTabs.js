export const TABS = [
  "Profile",
  "Tasks",
  "Habits",
  "Goals",
  "Calendar",
  "Notes",
  "Routines",
  "Shared",
  "Savings",
  "Split & Settle",
];

/** A tab of the user whose page is open. */
export const tabLink = (tab) => `?${new URLSearchParams({ tab })}`;
