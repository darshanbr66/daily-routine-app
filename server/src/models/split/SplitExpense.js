const mongoose = require("mongoose");

const { Schema } = mongoose;

/**
 * Group expense (database design §3.2). Mutable only through
 * expense.service.js, always inside runFinanceTransaction with a
 * version-conditional update; history lives in SplitExpenseRevision and
 * the money effect in SplitLedgerEntry.
 *
 * Money fields are integer minor units (safe integers); the validators
 * re-check Σ payers = Σ shares = amountMinor as a last line of defence
 * behind the engine.
 */
const CATEGORIES = Object.freeze([
  "food",
  "groceries",
  "transport",
  "fuel",
  "rent",
  "utilities",
  "shopping",
  "entertainment",
  "travel",
  "stay",
  "health",
  "education",
  "gifts",
  "household",
  "subscriptions",
  "other",
]);

const SPLIT_METHODS = Object.freeze(["equal", "exact", "percentage", "shares", "itemized"]);

const safeInt = (min) => ({
  validator: (value) => Number.isSafeInteger(value) && value >= min,
  message: `{PATH} must be a safe integer ≥ ${min}.`,
});

const payerSchema = new Schema(
  {
    member: { type: Schema.Types.ObjectId, required: true },
    user: { type: Schema.Types.ObjectId, ref: "User", default: null },
    paidMinor: { type: Number, required: true, validate: safeInt(1) },
  },
  { _id: false }
);

const shareSchema = new Schema(
  {
    member: { type: Schema.Types.ObjectId, required: true },
    user: { type: Schema.Types.ObjectId, ref: "User", default: null },
    shareMinor: { type: Number, required: true, validate: safeInt(1) },
  },
  { _id: false }
);

const receiptSchema = new Schema(
  {
    fileId: { type: Schema.Types.ObjectId, required: true },
    contentType: { type: String, enum: ["image/jpeg", "image/png", "image/webp"], required: true },
    size: { type: Number, required: true, validate: safeInt(1) },
    uploadedByMember: { type: Schema.Types.ObjectId, required: true },
    uploadedAt: { type: Date, required: true },
  },
  { _id: false }
);

function isGroupScope() {
  return this.scope !== "personal";
}

const sum = (list, key) => list.reduce((total, row) => total + BigInt(row[key]), 0n);

const splitExpenseSchema = new Schema(
  {
    // Phase 7: "personal" expenses belong to one user (owner), have no group, payers, shares or ledger entry
    scope: { type: String, enum: ["group", "personal"], default: "group" },
    group: { type: Schema.Types.ObjectId, ref: "SplitGroup", required: isGroupScope, default: null },
    owner: { type: Schema.Types.ObjectId, ref: "User", default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    createdByMember: { type: Schema.Types.ObjectId, required: isGroupScope, default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    description: { type: String, required: true, minlength: 1, maxlength: 120 },
    category: { type: String, enum: CATEGORIES, default: "other" },
    expenseDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    notes: { type: String, default: "", maxlength: 1000 },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    amountMinor: { type: Number, required: true, validate: safeInt(1) },
    payers: {
      type: [payerSchema],
      validate: { validator: (list) => list.length <= 10, message: "1–10 payers." },
    },
    splitMethod: { type: String, enum: SPLIT_METHODS, required: isGroupScope },
    splitInput: { type: Schema.Types.Mixed, required: isGroupScope }, // engine-validated request input
    splitDetails: { type: Schema.Types.Mixed, default: null }, // engine itemized breakdown
    shares: {
      type: [shareSchema],
      validate: { validator: (list) => list.length <= 50, message: "1–50 shares." },
    },
    receipts: {
      type: [receiptSchema],
      default: [],
      validate: { validator: (list) => list.length <= 5, message: "At most 5 receipts." },
    },
    status: { type: String, enum: ["active", "deleted"], default: "active" },
    version: { type: Number, default: 1, validate: safeInt(1) },
    currentLedgerEntry: { type: Schema.Types.ObjectId, default: null },
    idempotencyKey: { type: String, required: true, maxlength: 100 },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    // Phase 5 (financial rules §11.6.3): a dispute flag has no financial effect and never changes `version`
    dispute: {
      type: new Schema(
        {
          flagged: { type: Boolean, default: false },
          byMember: { type: Schema.Types.ObjectId, default: null },
          reason: { type: String, default: null, maxlength: 300 },
          at: { type: Date, default: null },
          resolvedByMember: { type: Schema.Types.ObjectId, default: null },
          resolution: { type: String, default: null, maxlength: 300 },
          resolvedAt: { type: Date, default: null },
        },
        { _id: false }
      ),
      default: null,
    },
  },
  { timestamps: true, collection: "split_expenses" }
);

/** Scope rules: a group expense has a group, payers and shares; a personal one has an owner and none of them. */
splitExpenseSchema.pre("validate", function checkScope() {
  if (this.scope === "personal") {
    if (!this.owner) this.invalidate("owner", "A personal expense needs an owner.");
    if (this.group) this.invalidate("group", "A personal expense has no group.");
    if ((this.payers || []).length || (this.shares || []).length || this.currentLedgerEntry || (this.receipts || []).length) {
      this.invalidate("scope", "A personal expense has no payers, shares, receipts or ledger entry.");
    }
    return;
  }
  if (this.owner) this.invalidate("owner", "A group expense has no owner.");
  if (!(this.payers || []).length) this.invalidate("payers", "1–10 payers.");
  if (!(this.shares || []).length) this.invalidate("shares", "1–50 shares.");
});

splitExpenseSchema.pre("validate", function checkTotals() {
  if (this.scope === "personal") return;
  if (!Array.isArray(this.payers) || !Array.isArray(this.shares)) return;
  if (!this.payers.every((p) => Number.isSafeInteger(p.paidMinor)) || !this.shares.every((s) => Number.isSafeInteger(s.shareMinor))) {
    return; // field validators report it
  }
  const amount = BigInt(this.amountMinor);
  if (sum(this.payers, "paidMinor") !== amount || sum(this.shares, "shareMinor") !== amount) {
    this.invalidate("amountMinor", "Payers and shares must each add up exactly to the amount.");
  }
});

splitExpenseSchema.index({ group: 1, status: 1, expenseDate: -1, _id: -1 });
splitExpenseSchema.index({ group: 1, expenseDate: -1, _id: -1 });
splitExpenseSchema.index({ group: 1, "shares.member": 1, expenseDate: -1 });
splitExpenseSchema.index({ group: 1, "payers.member": 1 });
splitExpenseSchema.index({ "shares.user": 1, status: 1, expenseDate: -1 });
splitExpenseSchema.index({ createdBy: 1, idempotencyKey: 1 }, { unique: true });
splitExpenseSchema.index({ owner: 1, status: 1, expenseDate: -1, _id: -1 }, { partialFilterExpression: { scope: "personal" } });
splitExpenseSchema.index({ group: 1, amountMinor: 1, expenseDate: 1, createdAt: -1 });

const SplitExpense = mongoose.model("SplitExpense", splitExpenseSchema);

module.exports = SplitExpense;
module.exports.CATEGORIES = CATEGORIES;
module.exports.SPLIT_METHODS = SPLIT_METHODS;
