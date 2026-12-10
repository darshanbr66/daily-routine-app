const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

const { Schema } = mongoose;

/**
 * Immutable settlement transition (database design §3.5; SL-10).
 * Exactly one null → pending and at most one terminal transition per
 * settlement (unique partial index on `to ≠ pending`).
 */
const CAPACITIES = Object.freeze(["recorder", "payer", "requester", "confirmer"]);

const splitSettlementTransitionSchema = new Schema(
  {
    settlement: { type: Schema.Types.ObjectId, ref: "SplitSettlement", required: true },
    group: { type: Schema.Types.ObjectId, ref: "SplitGroup", required: true },
    from: { type: String, enum: [null, "pending"], default: null },
    to: { type: String, enum: ["pending", "confirmed", "rejected", "cancelled"], required: true },
    terminal: { type: Boolean, default: false },
    actorUser: { type: Schema.Types.ObjectId, ref: "User", default: null },
    actorMember: { type: Schema.Types.ObjectId, required: true },
    actorCapacity: { type: String, enum: CAPACITIES, required: true },
    reason: { type: String, default: null, maxlength: 300 },
    ledgerEntry: { type: Schema.Types.ObjectId, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "split_settlement_transitions" }
);

splitSettlementTransitionSchema.pre("validate", function shape() {
  if ((this.from === null) !== (this.to === "pending")) this.invalidate("to", "the first transition is null → pending; later ones leave pending");
  this.terminal = this.to !== "pending";
  if (["rejected", "cancelled"].includes(this.to) && !(typeof this.reason === "string" && this.reason.trim().length >= 3)) this.invalidate("reason", "rejections and cancellations need a reason (3–300 characters)");
  if ((this.to === "confirmed") !== Boolean(this.ledgerEntry)) this.invalidate("ledgerEntry", "only a confirmation names its ledger entry");
});

splitSettlementTransitionSchema.index({ settlement: 1, createdAt: 1 });
splitSettlementTransitionSchema.index({ settlement: 1, terminal: 1 }, { unique: true });

preventMutation(splitSettlementTransitionSchema);

module.exports = mongoose.model("SplitSettlementTransition", splitSettlementTransitionSchema);
module.exports.CAPACITIES = CAPACITIES;
