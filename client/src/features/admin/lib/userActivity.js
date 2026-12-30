import { describeEvent } from "../../savings/lib/transactions.js";

const REASONS = { bounce: "an email was returned", complaint: "it was marked as spam" };

/** Consent, and why nothing is sent in spite of it. */
export const productEmailStatus = ({ productUpdates, emailSuppressed, isEmailVerified }) => {
  if (!productUpdates) return "Off";
  if (emailSuppressed) return `On, but blocked: ${REASONS[emailSuppressed] ?? "email refused"}`;
  if (!isEmailVerified) return "On, but the email isn't confirmed";
  return "On";
};

/** The tiles of the profile: [tab, main number, what it is made of] */
export const overviewTiles = ({ tasks, habits, goals, events, notes, routines, shared, savings, split }) => [
  ["Tasks", tasks.total, `${tasks.completed} completed`],
  ["Habits", habits.total],
  ["Goals", goals.total, `${goals.completed} completed`],
  ["Calendar", events.total, `${events.upcoming} upcoming`],
  ["Notes", notes.total],
  ["Routines", routines.total, `${routines.active} active`],
  ["Shared", shared.sent, `${shared.received} shared with them`],
  ["Savings", savings.savedDays, savings.savedDays === 1 ? "day saved" : "days saved"],
  ["Split & Settle", split.activeGroups, split.activeGroups === 1 ? "active group" : "active groups"],
];

const EXTRA_ACTIONS = {
  deposit: () => "Added to Extra Savings",
  allocation: () => "Moved to a day",
  // Without a day it took back a deposit
  reversal: ({ day }) => (day ? "Returned to Extra Savings" : "Deposit reversed"),
};

/** What a savings record did, in the words the user sees. */
export const describeSavingsRecord = (record) =>
  EXTRA_ACTIONS[record.action]?.(record) ?? describeEvent(record) ?? record.action;
