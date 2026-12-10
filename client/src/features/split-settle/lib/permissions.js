/**
 * UI mirror of the server role matrix (security §3.2). It only decides
 * which actions to SHOW; the server checks every action again.
 *
 * `group` is the active-member view from GET /split/groups/:id.
 */
const isActive = (group) => Boolean(group) && group.access === "active";
const isDirect = (group) => Boolean(group) && group.type === "direct";
const isManager = (group) => isActive(group) && (group.me.role === "owner" || group.me.role === "admin");
const isOwner = (group) => isActive(group) && group.me.role === "owner";

/** The group-level actions available to the viewer. */
export const groupActions = (group) => {
  const writable = isActive(group) && !isDirect(group) && group.status === "active";
  const archived = isActive(group) && group.status === "archived";
  return {
    edit: writable && isManager(group),
    addMembers: writable && Boolean(group.permissions && group.permissions.canAddMembers),
    archive: writable && isManager(group),
    unarchive: archived && !isDirect(group) && isManager(group),
    delete: isActive(group) && !isDirect(group) && isOwner(group),
    transferOwnership: writable && isOwner(group),
    leave: writable && !isOwner(group),
  };
};

/** The actions the viewer may take on one member row. */
export const memberActions = (group, member) => {
  const none = { changeRole: false, rename: false, invite: false, remove: false, makeOwner: false };
  if (!isActive(group) || isDirect(group) || group.status !== "active" || !member) return none;
  if (member.status !== "active" || member.isMe || member.isAnonymized) return none;
  const manages = isManager(group) && member.role !== "owner";
  return {
    changeRole: manages && !member.isPlaceholder,
    rename: manages && member.isPlaceholder,
    invite: manages && member.isPlaceholder,
    remove: manages,
    makeOwner: isOwner(group) && !member.isPlaceholder,
  };
};

export const ROLE_LABELS = Object.freeze({ owner: "Owner", admin: "Admin", member: "Member" });

/**
 * Active members first, then former members; by name within each. The
 * owner is not pinned to the top (neutral member presentation).
 */
export const sortMembers = (members) =>
  [...members].sort((a, b) => {
    const activeA = a.status === "active" ? 0 : 1;
    const activeB = b.status === "active" ? 0 : 1;
    if (activeA !== activeB) return activeA - activeB;
    return a.displayName.localeCompare(b.displayName);
  });

/**
 * May the viewer add expenses here? Active member, active group, not
 * financially locked. Every active member has the same rights over every
 * expense (create, edit, delete, restore, receipts) — there is no
 * creator- or owner-only expense action. Per-expense flags still come
 * from the expense view's `permissions`; the server checks every action.
 */
export const canAddExpense = (group) =>
  isActive(group) && group.status === "active" && !isFinanciallyLocked(group);

/** The public lock view is { locked: true, … } (phase-4 plan §6.3); `state` is the older internal shape. */
export const isFinanciallyLocked = (group) =>
  Boolean(group && group.financialLock && (group.financialLock.locked === true || group.financialLock.state === "locked"));

/** "Created by …" attribution for an expense (the viewer reads "you"). */
export const createdByText = (group, expense) => {
  if (!group || !expense || !expense.createdByMember) return null;
  const member = (group.members || []).find((m) => m.id === expense.createdByMember);
  if (!member) return "Created by a former member";
  if (member.isMe) return "Created by you";
  return `Created by ${member.displayName}${member.status !== "active" ? " (left the group)" : ""}`;
};
