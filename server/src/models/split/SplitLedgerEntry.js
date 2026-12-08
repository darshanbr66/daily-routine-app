const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

const { Schema } = mongoose;

/**
 * Append-only ledger entry (database design §3.6, financial rules §10).
 * Written only by ledger.service.js inside a finance transaction; never
 * updated or deleted. Balance(m) = Σ postings.deltaMinor for m.
 *
 * Model-level checks repeat the service's: safe integers, Σ postings = 0,
 * edges > 0.
 */
const KINDS = Object.freeze(["expense", "expense_reversal", "settlement", "waiver", "settlement_reversal", "correction"]);

const postingSchema = new Schema(
  {
    member: { type: Schema.Types.ObjectId, required: true },
    deltaMinor: {
      type: Number,
      required: true,
      validate: { validator: (v) => Number.isSafeInteger(v) && v !== 0, message: "deltaMinor must be a non-zero safe integer." },
    },
  },
  { _id: false }
);

const edgeSchema = new Schema(
  {
    from: { type: Schema.Types.ObjectId, required: true },
    to: { type: Schema.Types.ObjectId, required: true },
    amountMinor: {
      type: Number,
      required: true,
      validate: { validator: (v) => Number.isSafeInteger(v) && v > 0, message: "amountMinor must be a positive safe integer." },
    },
  },
  { _id: false }
);

const splitLedgerEntrySchema = new Schema(
  {
    group: { type: Schema.Types.ObjectId, ref: "SplitGroup", required: true },
    sequence: { type: Number, required: true, validate: { validator: (v) => Number.isSafeInteger(v) && v >= 1, message: "sequence must be an integer ≥ 1." } },
    kind: { type: String, enum: KINDS, required: true },
    source: {
      type: { type: String, enum: ["expense", "settlement", "recovery"], required: true },
      id: { type: Schema.Types.ObjectId, required: true },
      version: { type: Number, required: true, validate: { validator: (v) => Number.isSafeInteger(v) && v >= 1, message: "source.version must be an integer ≥ 1." } },
    },
    reverses: { type: Schema.Types.ObjectId, default: null },
    postings: { type: [postingSchema], default: [] },
    edges: { type: [edgeSchema], default: [] },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    actorUser: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "split_ledger_entries" }
);

splitLedgerEntrySchema.pre("validate", function checkBalanced() {
  const total = (this.postings || []).reduce((acc, p) => acc + BigInt(Number.isSafeInteger(p.deltaMinor) ? p.deltaMinor : 0), 0n);
  if (total !== 0n) this.invalidate("postings", "Ledger postings must add up to zero (N-1).");
});

splitLedgerEntrySchema.index({ group: 1, sequence: 1 }, { unique: true });
// One entry per (source, version, kind): an expense version is posted once and reversed once.
splitLedgerEntrySchema.index({ "source.type": 1, "source.id": 1, "source.version": 1, kind: 1 }, { unique: true });
splitLedgerEntrySchema.index({ group: 1, "postings.member": 1, sequence: 1 });

preventMutation(splitLedgerEntrySchema);

module.exports = mongoose.model("SplitLedgerEntry", splitLedgerEntrySchema);
module.exports.KINDS = KINDS;
