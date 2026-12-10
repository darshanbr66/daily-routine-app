/**
 * Financial redaction (phase-4 plan §6.2; R7 strict, S6).
 *
 * While a group is locked — or its balances could not be verified —
 * every response hides every amount: balances (balance.service builds
 * those with null figures) and recorded expenses (this module).
 * Expense records stay visible read-only with their non-financial fields;
 * receipts are hidden because a photo of a bill shows amounts.
 *
 * Redaction only ever builds a NEW response object from an allow-list of
 * fields; stored documents are never changed. Anything not listed here is
 * dropped from a redacted view, so a field added later can't leak.
 *
 * `scrubAmounts` is a last-line safety net applied to whole responses of
 * a locked group (middleware): it nulls every number under an amount-like
 * key at any depth.
 */
const nullAmounts = (list, idKey, amountKey) =>
  (Array.isArray(list) ? list : []).map((row) => ({ [idKey]: row && row[idKey] !== undefined ? row[idKey] : null, [amountKey]: null }));

/** Split input with member lists only (§6.2 table). */
const redactSplitInput = (splitInput) => {
  const input = splitInput && typeof splitInput === "object" ? splitInput : {};
  const out = {};
  if (Array.isArray(input.participants)) out.participants = input.participants.map(String);
  if (Array.isArray(input.exact)) out.exact = nullAmounts(input.exact, "memberId", "amountMinor");
  if (Array.isArray(input.percent)) out.percent = nullAmounts(input.percent, "memberId", "bps");
  if (Array.isArray(input.shares)) out.shares = nullAmounts(input.shares, "memberId", "shareUnits");
  if (Array.isArray(input.items)) {
    out.items = input.items.map((item) => ({
      label: item && typeof item.label === "string" ? item.label : null,
      amountMinor: null,
      consumers: nullAmounts(item && item.consumers, "memberId", "shareUnits"),
    }));
  }
  if (input.adjustments !== undefined) {
    out.adjustments = { taxMinor: null, serviceMinor: null, tipMinor: null, discountMinor: null };
  }
  return out;
};

/** Redacted expense view: same record, no figures, no receipts. */
const redactExpenseView = (view) => ({
  id: view.id,
  groupId: view.groupId,
  description: view.description,
  category: view.category,
  expenseDate: view.expenseDate,
  notes: view.notes,
  currency: view.currency,
  amountMinor: null,
  payers: nullAmounts(view.payers, "memberId", "paidMinor"),
  splitMethod: view.splitMethod,
  splitInput: redactSplitInput(view.splitInput),
  shares: nullAmounts(view.shares, "memberId", "shareMinor"),
  details: null,
  receipts: [],
  receiptCount: Array.isArray(view.receipts) ? view.receipts.length : 0,
  receiptsHidden: true,
  financialsHidden: true,
  status: view.status,
  version: view.version,
  createdByMember: view.createdByMember,
  createdAt: view.createdAt,
  updatedAt: view.updatedAt,
  deletedAt: view.deletedAt,
  dispute: view.dispute === undefined ? null : view.dispute, // non-financial (§11.6.3)
  permissions: view.permissions,
});

/** Redacted revision: who/when/what text, no figures. */
const redactRevisionView = (revision) => {
  const snapshot = revision.snapshot || {};
  return {
    version: revision.version,
    action: revision.action,
    snapshot: {
      description: snapshot.description,
      category: snapshot.category,
      expenseDate: snapshot.expenseDate,
      notes: snapshot.notes,
      currency: snapshot.currency,
      amountMinor: null,
      payers: nullAmounts(snapshot.payers, "memberId", "paidMinor"),
      splitMethod: snapshot.splitMethod,
      splitInput: redactSplitInput(snapshot.splitInput),
      shares: nullAmounts(snapshot.shares, "memberId", "shareMinor"),
      status: snapshot.status,
    },
    financialsHidden: true,
    actorMember: revision.actorMember,
    actorRole: revision.actorRole,
    reason: revision.reason,
    createdAt: revision.createdAt,
  };
};

const AMOUNT_KEY = /(Minor|^bps|^shareUnits)$/;

/**
 * Safety net for the `data` of a response (never error bodies): a deep
 * copy in which every number under an amount-like key (…Minor, bps,
 * shareUnits) is null, every `details` object (itemized breakdowns) is
 * null and every receipt list is empty. Never used to build a view.
 */
const scrubAmounts = (value, parentKey = "") => {
  if (Array.isArray(value)) {
    if (parentKey === "receipts") return [];
    return value.map((item) => scrubAmounts(item, parentKey));
  }
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "details" && v && typeof v === "object") out[k] = null;
      else if (AMOUNT_KEY.test(k) && typeof v === "number") out[k] = null;
      else out[k] = scrubAmounts(v, k);
    }
    return out;
  }
  return value;
};

module.exports = { redactExpenseView, redactRevisionView, redactSplitInput, scrubAmounts };
