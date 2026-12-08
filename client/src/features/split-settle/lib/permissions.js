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

/** Active members first (owner, admins, members), then former members. */
export const sortMembers = (members) => {
  const rank = { owner: 0, admin: 1, member: 2 };
  return [...members].sort((a, b) => {
    const activeA = a.status === "active" ? 0 : 1;
    const activeB = b.status === "active" ? 0 : 1;
    if (activeA !== activeB) return activeA - activeB;
    if (rank[a.role] !== rank[b.role]) return rank[a.role] - rank[b.role];
    return a.displayName.localeCompare(b.displayName);
  });
};

/**
 * Phase 3: may the viewer add expenses here? Active member, active
 * group, not financially locked. Edit/delete rights per expense come
 * from the expense view's `permissions`.
 */
export const canAddExpense = (group) =>
  isActive(group) && group.status === "active" && !(group.financialLock && group.financialLock.state === "locked");
