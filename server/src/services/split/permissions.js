const { SplitError } = require("../../utils/split/SplitError");

/**
 * Role matrix for groups and members (security §3.2, FR-2.2–FR-2.10).
 * Pure functions over a group document and the acting member; services
 * call them on the group read inside the transaction (fresh data), and
 * the group view exposes the results so the UI shows only allowed actions.
 */
const isManager = (member) => Boolean(member) && member.status === "active" && (member.role === "owner" || member.role === "admin");
const isOwner = (member) => Boolean(member) && member.status === "active" && member.role === "owner";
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
  /** Phase 3 (FR-3.5a, C12): the creator while active, or an active owner/admin. */
  editExpense: (group, actor, expense) =>
    Boolean(actor) &&
    actor.status === "active" &&
    Boolean(expense) &&
    (isManager(actor) || String(expense.createdByMember) === String(actor._id)),
  /** Receipts: creator, a payer, or an owner/admin (API §2). */
  addReceipt: (group, actor, expense) =>
    Boolean(actor) &&
    actor.status === "active" &&
    Boolean(expense) &&
    (isManager(actor) ||
      String(expense.createdByMember) === String(actor._id) ||
      expense.payers.some((payer) => String(payer.member) === String(actor._id))),
  /** Removing a receipt: its uploader, the expense creator, or an owner/admin. */
  removeReceipt: (group, actor, expense, receipt) =>
    Boolean(actor) &&
    actor.status === "active" &&
    Boolean(expense) &&
    Boolean(receipt) &&
    (isManager(actor) ||
      String(expense.createdByMember) === String(actor._id) ||
      String(receipt.uploadedByMember) === String(actor._id)),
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
  isRegistered,
  isPlaceholder,
  isDirect,
  forbidden,
};
