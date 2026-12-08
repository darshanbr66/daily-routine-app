const { can } = require("./permissions");
const { areReceiptUploadsEnabled } = require("../../utils/split/flags");

/**
 * Expense response views (API §3.13a). Member ids only — names come from
 * the group view the client already has. Former members only ever get
 * expenses that involve them (checked by the caller).
 */
const iso = (date) => (date ? new Date(date).toISOString() : null);

const involves = (expense, memberId) =>
  expense.payers.some((p) => String(p.member) === String(memberId)) ||
  expense.shares.some((s) => String(s.member) === String(memberId));

const expenseView = (expense, group, access) => {
  const actor = access && access.level === "active" ? access.member : null;
  const active = expense.status === "active";
  return {
    id: String(expense._id),
    groupId: String(expense.group),
    description: expense.description,
    category: expense.category,
    expenseDate: expense.expenseDate,
    notes: expense.notes,
    currency: expense.currency,
    amountMinor: expense.amountMinor,
    payers: expense.payers.map((p) => ({ memberId: String(p.member), paidMinor: p.paidMinor })),
    splitMethod: expense.splitMethod,
    splitInput: expense.splitInput,
    shares: expense.shares.map((s) => ({ memberId: String(s.member), shareMinor: s.shareMinor })),
    details: expense.splitDetails || null,
    receipts: expense.receipts.map((r) => ({
      id: String(r.fileId),
      contentType: r.contentType,
      size: r.size,
      uploadedByMember: String(r.uploadedByMember),
      uploadedAt: iso(r.uploadedAt),
    })),
    status: expense.status,
    version: expense.version,
    createdByMember: String(expense.createdByMember),
    createdAt: iso(expense.createdAt),
    updatedAt: iso(expense.updatedAt),
    deletedAt: iso(expense.deletedAt),
    permissions: {
      canEdit: Boolean(actor) && group.status === "active" && can.editExpense(group, actor, expense),
      canAddReceipt:
        areReceiptUploadsEnabled() && Boolean(actor) && group.status === "active" && active && can.addReceipt(group, actor, expense),
      canRemoveReceipts: Boolean(actor) && group.status === "active" && active && can.editExpense(group, actor, expense),
    },
  };
};

/** Immutable revision snapshot: member ids, amounts and user-entered text only. */
const snapshotOf = (expense) => ({
  description: expense.description,
  category: expense.category,
  expenseDate: expense.expenseDate,
  notes: expense.notes,
  currency: expense.currency,
  amountMinor: expense.amountMinor,
  payers: expense.payers.map((p) => ({ memberId: String(p.member), paidMinor: p.paidMinor })),
  splitMethod: expense.splitMethod,
  splitInput: expense.splitInput,
  shares: expense.shares.map((s) => ({ memberId: String(s.member), shareMinor: s.shareMinor })),
  status: expense.status,
});

const revisionView = (revision) => ({
  version: revision.version,
  action: revision.action,
  snapshot: revision.snapshot,
  actorMember: revision.actorMember ? String(revision.actorMember) : null,
  actorRole: revision.actorRole,
  reason: revision.reason,
  createdAt: iso(revision.createdAt),
});

module.exports = { expenseView, snapshotOf, revisionView, involves };
