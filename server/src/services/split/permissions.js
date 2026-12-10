const { SplitError } = require("../../utils/split/SplitError");

/**
 * Role matrix for groups and members (security §3.2, FR-2.2–FR-2.10).
 * Roles govern group management only; expense records are equal for
 * every active member (see editExpense).
 * Pure functions over a group document and the acting member; services
 * call them on the group read inside the transaction (fresh data), and
 * the group view exposes the results so the UI shows only allowed actions.
 */
const isManager = (member) => Boolean(member) && member.status === "active" && (member.role === "owner" || member.role === "admin");
const isOwner = (member) => Boolean(member) && member.status === "active" && member.role === "owner";
const isActiveMember = (member) => Boolean(member) && member.status === "active";
const isRegistered = (member) => Boolean(member) && Boolean(member.user) && !member.anonymized;
const isPlaceholder = (member) => Boolean(member) && !member.user && !member.anonymized;
const isDirect = (group) => group.type === "direct";

const can = {
  editGroup: (group, actor) => !isDirect(group) && isManager(actor),
  addMembers: (group, actor) =>
    !isDirect(group) &&
    Boolean(actor) &&
    actor.status === "active" &&
    (isManager(actor) || Boolean(group.settings && group.settings.membersCanAddMembers)),
  /** Remove, change role, rename placeholder, invites: owner/admin, never on the owner, never on self. */
  manageMember: (group, actor, target) =>
    !isDirect(group) &&
    isManager(actor) &&
    Boolean(target) &&
    target.role !== "owner" &&
    String(target._id) !== String(actor._id),
  transferOwnership: (group, actor) => !isDirect(group) && isOwner(actor),
  archive: (group, actor) => !isDirect(group) && isManager(actor),
  deleteGroup: (group, actor) => !isDirect(group) && isOwner(actor),
  leave: (group, actor) => !isDirect(group) && Boolean(actor) && actor.status === "active" && actor.role !== "owner",
  /**
   * Expense records (FR-3.5a, revised 2026-12-10): every ACTIVE member has
   * the same rights over every expense in the group — create, edit,
   * delete, restore, add and remove receipts. Neither the expense creator
   * nor the group owner/admins get extra expense rights; the actor of each
   * change is recorded in the revision and activity history instead.
   * Former members and outsiders never pass (they are not active), and
   * the group/lock gates still run before these checks.
   */
  editExpense: (group, actor, expense) => isActiveMember(actor) && Boolean(expense),
  addReceipt: (group, actor, expense) => isActiveMember(actor) && Boolean(expense),
  removeReceipt: (group, actor, expense, receipt) => isActiveMember(actor) && Boolean(expense) && Boolean(receipt),
};

const forbidden = (message) => new SplitError(403, "FORBIDDEN_ROLE", message);

const directRestricted = () =>
  new SplitError(409, "DIRECT_GROUP_RESTRICTED", "Two-person balances can't be renamed, archived or have members changed.");

/** Throws the right error when `allowed` is false. */
const assertAllowed = (allowed, group, message) => {
  if (allowed) return;
  if (isDirect(group)) throw directRestricted();
  throw forbidden(message);
};

/** Flags for the UI; the server checks every action again. */
const permissionsFor = (group, actor) => ({
  canEditGroup: can.editGroup(group, actor),
  canAddMembers: can.addMembers(group, actor),
  canManageMembers: !isDirect(group) && isManager(actor),
  canTransferOwnership: can.transferOwnership(group, actor),
  canArchive: can.archive(group, actor),
  canDelete: can.deleteGroup(group, actor),
  canLeave: can.leave(group, actor),
});

module.exports = {
  can,
  assertAllowed,
  permissionsFor,
  isManager,
  isOwner,
  isActiveMember,
  isRegistered,
  isPlaceholder,
  isDirect,
  forbidden,
};
