const mongoose = require("mongoose");

const { isSingleGroupFilter } = require("./immutable");

const { Schema } = mongoose;

/**
 * Settlement (database design §3.4; financial rules §7; ADR-008).
 *
 * kind     payment | waiver | reversal (role table §7.1)
 * payer    LEDGER payer   (payment: who paid · waiver: debtor · reversal: the original's receiver)
 * receiver LEDGER receiver (payment: who received · waiver: creditor · reversal: the original's payer)
 * confirmerMember is fixed at creation and is the only member who can
 * confirm or reject (SL-2). Nothing confirms, cancels or expires
 * automatically (SL-7, C8): there is no TTL and no job touches `status`.
 *
 * Mutability guard: after creation only status, statusChangedAt,
 * ledgerEntry, reminders and updatedAt may change (plus the anonymization
 * of *User references, Phase 6), and `status` only through an update whose
 * filter requires `status: "pending"` (SL-4, SL-5). Deletes are refused
 * except the purge of one deleted group ({ group } exactly).
 */
const KINDS = Object.freeze(["payment", "waiver", "reversal"]);
const STATUSES = Object.freeze(["pending", "confirmed", "rejected", "cancelled"]);
const METHODS = Object.freeze(["cash", "upi", "bank", "other"]);
const MUTABLE = new Set(["status", "statusChangedAt", "ledgerEntry", "reminders", "reminders.count", "reminders.lastSentAt", "updatedAt", "payerUser", "receiverUser", "confirmerUser"]);

const safeAmount = {
  validator: (v) => Number.isSafeInteger(v) && v > 0,
  message: "amountMinor must be a positive safe integer",
};

const splitSettlementSchema = new Schema(
  {
    group: { type: Schema.Types.ObjectId, ref: "SplitGroup", required: true },
    kind: { type: String, enum: KINDS, required: true },
    reverses: { type: Schema.Types.ObjectId, default: null },
    requestedBy: { type: Schema.Types.ObjectId, default: null },
    payer: { type: Schema.Types.ObjectId, required: true },
    payerUser: { type: Schema.Types.ObjectId, ref: "User", default: null },
    receiver: { type: Schema.Types.ObjectId, required: true },
    receiverUser: { type: Schema.Types.ObjectId, ref: "User", default: null },
    amountMinor: { type: Number, required: true, validate: safeAmount },
    currency: { type: String, required: true },
    method: { type: String, enum: METHODS, default: "other" },
    reference: { type: String, default: "", maxlength: 60 },
    note: { type: String, default: "", maxlength: 300 },
    settledOn: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    status: { type: String, enum: STATUSES, default: "pending" },
    confirmerMember: { type: Schema.Types.ObjectId, required: true },
    confirmerUser: { type: Schema.Types.ObjectId, ref: "User", default: null },
    reminders: {
      count: { type: Number, default: 0 },
      lastSentAt: { type: Date, default: null },
    },
    recordedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    recordedByMember: { type: Schema.Types.ObjectId, required: true },
    statusChangedAt: { type: Date, default: null },
    allowOverpayment: { type: Boolean, default: false },
    ledgerEntry: { type: Schema.Types.ObjectId, default: null },
    idempotencyKey: { type: String, required: true },
  },
  { timestamps: true, collection: "split_settlements" }
);

splitSettlementSchema.pre("validate", function checkRoles() {
  if (String(this.payer) === String(this.receiver)) this.invalidate("receiver", "payer and receiver must differ");
  if ((this.kind === "reversal") !== Boolean(this.reverses)) this.invalidate("reverses", "only reversals name the settlement they reverse");
  if ((this.kind === "reversal") !== Boolean(this.requestedBy)) this.invalidate("requestedBy", "only reversals have a requester");
  if (this.kind === "payment" && String(this.confirmerMember) !== String(this.receiver)) this.invalidate("confirmerMember", "a payment is confirmed by its receiver");
  if (this.kind === "waiver" && String(this.confirmerMember) !== String(this.receiver)) this.invalidate("confirmerMember", "a waiver is confirmed by the creditor");
  if (this.kind === "reversal") {
    const parties = [String(this.payer), String(this.receiver)];
    if (!parties.includes(String(this.requestedBy)) || !parties.includes(String(this.confirmerMember)) || String(this.requestedBy) === String(this.confirmerMember)) {
      this.invalidate("confirmerMember", "a reversal is confirmed by the counterparty of its requester");
    }
  }
});

splitSettlementSchema.index({ group: 1, createdAt: -1 });
splitSettlementSchema.index({ confirmerUser: 1, status: 1 });
splitSettlementSchema.index({ status: 1, createdAt: 1 }, { partialFilterExpression: { status: "pending" } });
splitSettlementSchema.index({ group: 1, status: 1, payer: 1, receiver: 1 });
splitSettlementSchema.index({ reverses: 1, status: 1 });
splitSettlementSchema.index({ recordedBy: 1, idempotencyKey: 1 }, { unique: true });

/* ---------------- mutability guard (SL-4, SL-5) ---------------- */
const guardError = (message) => {
  const error = new Error(`Settlement records can't be changed that way: ${message}`);
  error.status = 403;
  return error;
};
const touchedFields = (update, upsert) => {
  const fields = [];
  if (Array.isArray(update)) return ["<pipeline>"];
  for (const [key, value] of Object.entries(update || {})) {
    if (key === "$setOnInsert" && !upsert) continue; // Mongoose adds createdAt here; it only applies to inserts
    if (key.startsWith("$")) {
      if (!["$set", "$inc", "$currentDate"].includes(key)) fields.push(key);
      else fields.push(...Object.keys(value || {}));
    } else fields.push(key);
  }
  return fields;
};
function guardUpdate() {
  const update = this.getUpdate();
  const fields = touchedFields(update, Boolean(this.getOptions().upsert));
  const bad = fields.filter((f) => !MUTABLE.has(f));
  if (bad.length > 0) throw guardError(`fields ${bad.join(", ")}`);
  if (fields.includes("status") && this.getFilter().status !== "pending") throw guardError("status changes need a { status: \"pending\" } filter");
}
for (const op of ["updateOne", "updateMany", "findOneAndUpdate"]) splitSettlementSchema.pre(op, guardUpdate);
for (const op of ["replaceOne", "findOneAndReplace", "findOneAndDelete", "deleteOne"]) {
  splitSettlementSchema.pre(op, () => {
    throw guardError(op);
  });
}
splitSettlementSchema.pre("bulkWrite", () => {
  throw guardError("bulkWrite");
});
splitSettlementSchema.pre("updateOne", { document: true, query: false }, () => {
  throw guardError("document updateOne");
});
splitSettlementSchema.pre("deleteOne", { document: true, query: false }, () => {
  throw guardError("document deleteOne");
});
splitSettlementSchema.pre("deleteMany", function onlyGroupPurge() {
  if (!isSingleGroupFilter(this.getFilter())) throw guardError("deleteMany outside a group purge");
});
splitSettlementSchema.pre("save", function noResave() {
  if (!this.isNew) throw guardError("save of an existing settlement");
});

const SplitSettlement = mongoose.model("SplitSettlement", splitSettlementSchema);
module.exports = SplitSettlement;
module.exports.KINDS = KINDS;
module.exports.STATUSES = STATUSES;
module.exports.METHODS = METHODS;
