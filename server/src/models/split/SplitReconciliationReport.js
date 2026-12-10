const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");
const { canonicalize, domainHash, CONTEXTS } = require("../../services/split/canonical");

const { Schema } = mongoose;

/**
 * Stored reconciliation report — append-only (phase-4 plan §4.4, S7;
 * database design §3.10a). Stored for three purposes only:
 *   failure     — a run that found a problem (the group is locked)
 *   checkpoint  — the clean run a checkpoint is created from (Step 4.4)
 *   pre_unlock  — the clean run that justifies an unlock (Step 4.6)
 * `report` is the canonical body (member ids, vectors, findings — no
 * names, emails or timestamps); `reportHash` is its domain-separated
 * SHA-256. Each report is tied to the exact ledger `sequence` it covers,
 * and storing it is conditional on the group still being at it.
 */
const PURPOSES = Object.freeze(["failure", "checkpoint", "pre_unlock"]);

const splitReconciliationReportSchema = new Schema(
  {
    group: { type: Schema.Types.ObjectId, ref: "SplitGroup", required: true },
    purpose: { type: String, enum: PURPOSES, required: true },
    sequence: { type: Number, required: true, validate: { validator: (v) => Number.isSafeInteger(v) && v >= 0 } },
    // -1: the group's own writeSeq was not a safe integer (reported as found)
    writeSeq: { type: Number, required: true, validate: { validator: (v) => Number.isSafeInteger(v) && v >= -1 } },
    reportHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    report: { type: String, required: true },
    incidentId: { type: String, default: undefined },
    publicRef: { type: String, default: undefined },
    worker: {
      type: new Schema({ owner: { type: String, required: true }, fence: { type: Number, required: true } }, { _id: false }),
      default: null,
    },
    recoveryActionId: { type: Schema.Types.ObjectId, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "split_reconciliation_reports" }
);

// Integrity: `report` is canonical text of this group's report at `sequence`, and
// `reportHash` is its domain-separated hash. Nothing else can be stored.
splitReconciliationReportSchema.pre("validate", function checkReport() {
  let body;
  try {
    body = JSON.parse(this.report);
    if (canonicalize(body) !== this.report) throw new Error("not canonical");
  } catch {
    this.invalidate("report", "report must be canonical JSON");
    return;
  }
  if (domainHash(CONTEXTS.reconciliationReport, this.report) !== this.reportHash) this.invalidate("reportHash", "reportHash doesn't match the report");
  if (body.group !== String(this.group) || body.sequence !== this.sequence || body.writeSeq !== this.writeSeq) this.invalidate("report", "report belongs to another group, sequence or writeSeq");
  if ((this.purpose === "failure") !== (body.result === "failed")) this.invalidate("purpose", "only failed reports are stored as failures");
});

splitReconciliationReportSchema.index({ group: 1, sequence: 1, purpose: 1, reportHash: 1 }, { unique: true });
splitReconciliationReportSchema.index({ group: 1, createdAt: -1 });
splitReconciliationReportSchema.index({ incidentId: 1 }, { sparse: true });
splitReconciliationReportSchema.index({ publicRef: 1 }, { sparse: true });

preventMutation(splitReconciliationReportSchema);

module.exports = mongoose.model("SplitReconciliationReport", splitReconciliationReportSchema);
module.exports.PURPOSES = PURPOSES;
