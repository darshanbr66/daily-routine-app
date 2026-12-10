const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");
const { contentProblems, linkProblems } = require("../../services/split/checkpoint");
require("./SplitReconciliationReport"); // the linked report model

const { Schema } = mongoose;

/**
 * Ledger checkpoint — append-only (phase-4 plan §4.5, S1; database design
 * §3.10b; Step 4.4). The members' ledger balances after exactly the first
 * `sequence` entries of the group, tied to the clean reconciliation report
 * that verified them. No names, no amounts other than balances, no TTL.
 *
 *   balances      non-zero members only, sorted by member id (absent = 0)
 *   balancesHash  domain hash of { v, group, sequence, entryCount, balances }
 *   reportId      the stored "checkpoint" report (same group and sequence)
 *   reportHash    that report's hash
 *
 * Validation runs the same checks as reconciliation and the write path
 * (services/split/checkpoint.js), including loading the linked report in
 * the caller's session: a checkpoint can only be stored next to its clean
 * report, in the same transaction. Created only by
 * reconciliation.service.recordResult (fenced; Step 4.5 supplies the
 * lease). Never updated or deleted.
 */
const rowSchema = new Schema(
  {
    member: { type: Schema.Types.ObjectId, required: true },
    balanceMinor: {
      type: Number,
      required: true,
      validate: { validator: (v) => Number.isSafeInteger(v) && v !== 0, message: "balanceMinor must be a non-zero safe integer." },
    },
  },
  { _id: false }
);

const isPositiveSafe = (v) => Number.isSafeInteger(v) && v >= 1;

const splitLedgerCheckpointSchema = new Schema(
  {
    group: { type: Schema.Types.ObjectId, ref: "SplitGroup", required: true },
    sequence: { type: Number, required: true, validate: { validator: isPositiveSafe } },
    entryCount: { type: Number, required: true, validate: { validator: isPositiveSafe } },
    balances: { type: [rowSchema], default: undefined, required: true },
    balancesHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    reportId: { type: Schema.Types.ObjectId, ref: "SplitReconciliationReport", required: true },
    reportHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "split_ledger_checkpoints" }
);

splitLedgerCheckpointSchema.pre("validate", async function checkCheckpoint() {
  const plain = {
    group: this.group,
    sequence: this.sequence,
    entryCount: this.entryCount,
    balances: (this.balances || []).map((row) => ({ member: row.member, balanceMinor: row.balanceMinor })),
    balancesHash: this.balancesHash,
    reportId: this.reportId,
    reportHash: this.reportHash,
  };
  const content = contentProblems(plain);
  if (content.length > 0) {
    this.invalidate("balances", `invalid checkpoint: ${content.join("; ")}`);
    return;
  }
  const report = await mongoose
    .model("SplitReconciliationReport")
    .findById(this.reportId)
    .session(this.$session() || null)
    .lean();
  const link = linkProblems(plain, report);
  if (link.length > 0) this.invalidate("reportId", `invalid checkpoint report: ${link.join("; ")}`);
});

// unique per group and sequence; also serves "latest checkpoint before sequence s"
splitLedgerCheckpointSchema.index({ group: 1, sequence: 1 }, { unique: true });

preventMutation(splitLedgerCheckpointSchema);

module.exports = mongoose.model("SplitLedgerCheckpoint", splitLedgerCheckpointSchema);
