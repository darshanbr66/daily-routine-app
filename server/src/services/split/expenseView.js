const { can } = require("./permissions");
const { areReceiptUploadsEnabled } = require("../../utils/split/flags");
const { redactExpenseView, redactRevisionView } = require("./redaction");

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
    dispute: disputeView(expense.dispute),
    permissions: {
      canFlag: Boolean(actor) && group.status === "active" && active && !(expense.dispute && expense.dispute.flagged) && involves(expense, actor._id),
      canResolveFlag: Boolean(actor) && group.status === "active" && Boolean(expense.dispute && expense.dispute.flagged),
      canEdit: Boolean(actor) && group.status === "active" && can.editExpense(group, actor, expense),
      canAddReceipt:
        areReceiptUploadsEnabled() && Boolean(actor) && group.status === "active" && active && can.addReceipt(group, actor, expense),
      canRemoveReceipts: Boolean(actor) && group.status === "active" && active && can.editExpense(group, actor, expense),
    },
  };
};

/** Dispute flag (non-financial, §11.6.3): who, why, when, and how it was resolved. */
function disputeView(d) {
  if (!d || (!d.flagged && !d.resolvedAt)) return null;
  return {
    flagged: Boolean(d.flagged),
    byMemberId: d.byMember ? String(d.byMember) : null,
    reason: d.reason || null,
    at: d.at ? new Date(d.at).toISOString() : null,
    resolvedByMemberId: d.resolvedByMember ? String(d.resolvedByMember) : null,
    resolution: d.resolution || null,
    resolvedAt: d.resolvedAt ? new Date(d.resolvedAt).toISOString() : null,
  };
}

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

/**
 * The expense as a response shows it (R7 strict, phase-4 plan §6.2):
 * full figures with `financialsHidden: false`, or — while the group is
 * locked or its balances are unverified — the redacted record.
 */
const presentExpense = (expense, group, access, { hidden }) => {
  const view = expenseView(expense, group, access);
  return hidden ? redactExpenseView(view) : { ...view, financialsHidden: false };
};

const presentRevision = (revision, { hidden }) => {
  const view = revisionView(revision);
  return hidden ? redactRevisionView(view) : { ...view, financialsHidden: false };
};

module.exports = { expenseView, presentExpense, presentRevision, snapshotOf, revisionView, involves };
