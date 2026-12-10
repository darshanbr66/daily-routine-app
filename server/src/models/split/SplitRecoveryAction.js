const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

const { Schema } = mongoose;

/**
 * One executed recovery step — append-only audit record (phase-4 plan
 * §8.4, §12; financial rules §11.8; Step 4.6). Written in the SAME
 * transaction as the step it records. `{ incidentId, step }` is unique, so
 * a step can never run twice; an approval id can be used once per step.
 *
 * Holds internal identifiers only (incident id, operator id, member ids,
 * hashes and signed envelopes): never names, emails or user ids of
 * members. The reconciliation core reads `{ _id, group, ledgerEntryIds }`
 * (R09: every correction entry must be listed by its action).
 */
const ACTIONS = Object.freeze(["apply", "unlock"]);
const HASH = /^[a-f0-9]{64}$/;

const envelopeSchema = new Schema(
  {
    alg: { type: String, required: true },
    keyId: { type: String, required: true },
    context: { type: String, required: true },
    payload: { type: String, required: true },
    signature: { type: String, required: true },
  },
  { _id: false }
);

const vectorRow = new Schema({ member: { type: String, required: true }, minor: { type: Schema.Types.Mixed, required: true } }, { _id: false });

const splitRecoveryActionSchema = new Schema(
  {
    incidentId: { type: String, required: true, match: /^INC-[0-9]{8}-[0-9a-f]{8}$/ },
    step: { type: Number, required: true, min: 1, max: 2 },
    action: { type: String, enum: ACTIONS, required: true },
    group: { type: Schema.Types.ObjectId, ref: "SplitGroup", required: true },
    operator: {
      type: { type: String, enum: ["operator"], required: true },
      id: { type: String, required: true, match: /^op:[a-z0-9][a-z0-9_-]{0,62}$/ },
    },
    environment: { type: String, enum: ["production", "non-production"], required: true },
    registryVersion: { type: Number, default: null },
    registryHash: { type: String, default: null, match: HASH },
    registry: { type: envelopeSchema, default: null },
    packetHash: { type: String, required: true, match: HASH },
    submission: { type: envelopeSchema, default: null },
    approval: {
      type: new Schema({ approvalId: { type: String, required: true, match: /^[a-f0-9]{32}$/ }, envelope: { type: envelopeSchema, required: true } }, { _id: false }),
      default: null,
    },
    preStateHash: { type: String, required: true, match: HASH },
    before: { L: [vectorRow], K: [vectorRow] },
    after: { L: [vectorRow], K: [vectorRow] },
    ledgerEntryIds: { type: [Schema.Types.ObjectId], default: [] },
    reportIds: { type: [Schema.Types.ObjectId], default: [] },
    reportHashes: { type: [String], default: [] },
    expectedPostReconciliationHash: { type: String, required: true, match: HASH },
    reason: { type: String, default: null, maxlength: 500 },
    commit: { type: String, default: null, maxlength: 64 },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "split_recovery_actions" }
);

splitRecoveryActionSchema.index({ incidentId: 1, step: 1 }, { unique: true });
splitRecoveryActionSchema.index(
  { "approval.approvalId": 1, step: 1 },
  { unique: true, partialFilterExpression: { "approval.approvalId": { $type: "string" } } }
);
splitRecoveryActionSchema.index({ group: 1, createdAt: -1 });
splitRecoveryActionSchema.index({ registryVersion: -1 });

preventMutation(splitRecoveryActionSchema);

module.exports = mongoose.model("SplitRecoveryAction", splitRecoveryActionSchema);
module.exports.ACTIONS = ACTIONS;
