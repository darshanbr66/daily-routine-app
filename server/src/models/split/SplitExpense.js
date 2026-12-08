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

const sum = (list, key) => list.reduce((total, row) => total + BigInt(row[key]), 0n);

const splitExpenseSchema = new Schema(
  {
    scope: { type: String, enum: ["group"], default: "group" }, // "personal" arrives in Phase 7
    group: { type: Schema.Types.ObjectId, ref: "SplitGroup", required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    createdByMember: { type: Schema.Types.ObjectId, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    description: { type: String, required: true, minlength: 1, maxlength: 120 },
    category: { type: String, enum: CATEGORIES, default: "other" },
    expenseDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    notes: { type: String, default: "", maxlength: 1000 },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    amountMinor: { type: Number, required: true, validate: safeInt(1) },
    payers: {
      type: [payerSchema],
      validate: { validator: (list) => list.length >= 1 && list.length <= 10, message: "1–10 payers." },
    },
    splitMethod: { type: String, enum: SPLIT_METHODS, required: true },
    splitInput: { type: Schema.Types.Mixed, required: true }, // engine-validated request input
    splitDetails: { type: Schema.Types.Mixed, default: null }, // engine itemized breakdown
    shares: {
      type: [shareSchema],
      validate: { validator: (list) => list.length >= 1 && list.length <= 50, message: "1–50 shares." },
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
  },
  { timestamps: true, collection: "split_expenses" }
);

splitExpenseSchema.pre("validate", function checkTotals() {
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
splitExpenseSchema.index({ group: 1, amountMinor: 1, expenseDate: 1, createdAt: -1 });

const SplitExpense = mongoose.model("SplitExpense", splitExpenseSchema);

module.exports = SplitExpense;
module.exports.CATEGORIES = CATEGORIES;
module.exports.SPLIT_METHODS = SPLIT_METHODS;
