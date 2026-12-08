const { permissionsFor, isManager, isPlaceholder } = require("./permissions");
const { LOCKED_MESSAGE } = require("./groupGate");

/**
 * Phase 4 (P3, P4, R7): these builders never put a cached balance in a
 * view — every balance field starts as null and only balance.service
 * fills in ledger-derived, verified values.
 */

/**
 * Access levels and response views (security §3.1, §3.3; API §3.3, §3.10).
 *
 *   active — the caller is an active member: full view per role.
 *   former — the caller left or was removed and is not anonymized:
 *            read-only view of records involving them only.
 *   null   — anyone else (including app admins): the route answers 404.
 *
 * A user has at most one member record per group (re-adding reuses it;
 * linking a placeholder is refused for users who already have one).
 */
const findMemberOfUser = (group, userId) =>
  group.members.find((member) => member.user && String(member.user) === String(userId) && !member.anonymized) || null;

const resolveAccess = (group, userId) => {
  if (!group || group.status === "deleted") return null;
  const member = findMemberOfUser(group, userId);
  if (!member) return null;
  if (member.status === "active") return { level: "active", member };
  if (member.status === "left" || member.status === "removed") return { level: "former", member };
  return null;
};

const iso = (date) => (date ? new Date(date).toISOString() : null);

/** Public lock view (S5): message, public reference and date only. */
const lockView = (group) => {
  const lock = group.financialLock;
  if (!lock || lock.state !== "locked") return { locked: false };
  return {
    locked: true,
    message: LOCKED_MESSAGE,
    reference: lock.publicRef || null,
    since: lock.lockedAt ? new Date(lock.lockedAt).toISOString().slice(0, 10) : null,
  };
};

const activeCount = (group) => group.members.filter((member) => member.status === "active").length;

/** Group card in "my groups". */
const summaryView = (group, access) => ({
  id: String(group._id),
  name: group.name,
  type: group.type,
  icon: group.icon,
  color: group.color,
  currency: group.currency,
  status: group.status,
  access: access.level,
  myRole: access.level === "active" ? access.member.role : null,
  memberCount: activeCount(group),
  myBalanceMinor: null,
  financialLock: lockView(group),
  updatedAt: iso(group.updatedAt),
});

const activeMemberView = (member, viewer) => ({
  id: String(member._id),
  userId: member.user ? String(member.user) : null,
  displayName: member.displayName,
  role: member.role,
  status: member.status,
  isPlaceholder: isPlaceholder(member),
  isAnonymized: Boolean(member.anonymized),
  isMe: String(member._id) === String(viewer._id),
  balanceMinor: null,
  joinedAt: iso(member.joinedAt),
  leftAt: iso(member.leftAt),
  // a placeholder's contact email: owner/admin only, never registered users' emails
  ...(isPlaceholder(member) && isManager(viewer) ? { email: member.email || null } : {}),
});

/** Full view for an active member. */
const activeGroupView = (group, viewer) => ({
  id: String(group._id),
  name: group.name,
  type: group.type,
  icon: group.icon,
  color: group.color,
  currency: group.currency,
  status: group.status,
  settings: {
    simplifyDebts: group.settings.simplifyDebts,
    membersCanAddMembers: group.settings.membersCanAddMembers,
  },
  financialLock: lockView(group),
  access: "active",
  me: { memberId: String(viewer._id), role: viewer.role, balanceMinor: null },
  members: group.members.map((member) => activeMemberView(member, viewer)),
  balancesAsOfSequence: group.ledgerSeq,
  totals: { expenseCount: group.expenseCount || 0 },
  permissions: permissionsFor(group, viewer),
  createdAt: iso(group.createdAt),
});

/**
 * Former member: group name, icon, currency, status; display names of
 * members who were in the group while they were (no emails, roles,
 * balances or later member changes); their own final balance.
 */
const formerGroupView = (group, viewer) => {
  const leftAt = viewer.leftAt ? new Date(viewer.leftAt) : null;
  const visible = group.members.filter((member) => !leftAt || new Date(member.joinedAt) <= leftAt);
  return {
    id: String(group._id),
    name: group.name,
    icon: group.icon,
    color: group.color,
    currency: group.currency,
    status: group.status,
    financialLock: lockView(group),
    access: "former",
    me: {
      memberId: String(viewer._id),
      status: viewer.status,
      balanceMinor: null,
      leftAt: iso(viewer.leftAt),
    },
    members: visible.map((member) => ({ id: String(member._id), displayName: member.displayName })),
  };
};

const groupView = (group, access) =>
  access.level === "active" ? activeGroupView(group, access.member) : formerGroupView(group, access.member);

module.exports = {
  findMemberOfUser,
  resolveAccess,
  summaryView,
  groupView,
  activeCount,
};
