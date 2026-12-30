const GREEN = "bg-green-100 text-green-700";
const RED = "bg-red-100 text-red-700";
const AMBER = "bg-amber-100 text-amber-700";
const BLUE = "bg-blue-100 text-blue-700";
const PURPLE = "bg-purple-100 text-purple-700";
const GREY = "bg-slate-100 text-slate-700";

const COLORS = {
  // Accounts
  active: GREEN,
  blocked: RED,
  inactive: GREY,
  admin: PURPLE,
  user: BLUE,
  // Shared notes
  expired: AMBER,
  stopped: GREY,
  // Announcements
  draft: GREY,
  scheduled: BLUE,
  sending: AMBER,
  paused: AMBER,
  completed: GREEN,
  cancelled: GREY,
  // Deliveries
  pending: GREY,
  retry: AMBER,
  sent: GREEN,
  failed: RED,
  bounced: RED,
  unknown: AMBER,
  skipped: GREY,
};

function StatusBadge({ value }) {
  return (
    <span
      className={`inline-block rounded-full px-3 py-1 text-xs font-semibold capitalize ${COLORS[value] ?? GREY}`}
    >
      {value}
    </span>
  );
}

export default StatusBadge;
