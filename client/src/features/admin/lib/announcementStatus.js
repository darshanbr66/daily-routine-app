/** What an administrator can do with an announcement in each status. */
const ACTIONS = {
  draft: ["edit", "schedule", "delete"],
  scheduled: ["unschedule", "pause", "cancel"],
  sending: ["pause", "cancel"],
  paused: ["resume", "cancel"],
  completed: [],
  cancelled: [],
};

/** One that has started can't become a draft again. */
export const actionsFor = ({ status, startedAt }) =>
  (ACTIONS[status] ?? []).filter((action) => action !== "unschedule" || !startedAt);

export const DELIVERY_STATUSES = [
  "pending",
  "sending",
  "retry",
  "sent",
  "failed",
  "bounced",
  "unknown",
  "skipped",
  "cancelled",
];

const OPEN = ["pending", "sending", "retry"];

/** { total, done, percent } from the numbers per delivery status. */
export const progressOf = (progress = {}) => {
  const total = DELIVERY_STATUSES.reduce((sum, status) => sum + (progress[status] ?? 0), 0);
  const open = OPEN.reduce((sum, status) => sum + (progress[status] ?? 0), 0);
  const done = total - open;
  return { total, done, percent: total === 0 ? 0 : Math.floor((done / total) * 100) };
};

/** Whether the numbers can still change without anyone clicking. */
export const isLive = ({ status }) => status === "scheduled" || status === "sending";
