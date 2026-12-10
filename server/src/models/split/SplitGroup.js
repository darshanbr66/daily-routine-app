const mongoose = require("mongoose");

const { Schema } = mongoose;

/**
 * Split & Settle group (database design §3.1).
 *
 * Members are embedded (bounded: at most MAX_ACTIVE_MEMBERS active and
 * MAX_MEMBER_RECORDS records including former members). A member's `_id`
 * is the memberId used in all money data and never changes, also when a
 * former member is re-added or a placeholder is linked to an account.
 *
 * `role`, `status`, `balanceMinor`, `ledgerSeq`, `writeSeq` and
 * `financialLock` are never taken from a request (security §4).
 */
const GROUP_TYPES = Object.freeze(["home", "trip", "couple", "work", "other", "direct"]);
const MEMBER_ROLES = Object.freeze(["owner", "admin", "member"]);
const MEMBER_STATUSES = Object.freeze(["active", "left", "removed"]);
const GROUP_STATUSES = Object.freeze(["active", "archived", "deleted"]);

const isSafeInteger = (value) => Number.isSafeInteger(value);

const memberSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", default: null },
    displayName: { type: String, required: true, trim: true, minlength: 1, maxlength: 60 },
    email: { type: String, default: null, lowercase: true, trim: true, maxlength: 254 },
    role: { type: String, enum: MEMBER_ROLES, required: true, default: "member" },
    status: { type: String, enum: MEMBER_STATUSES, required: true, default: "active" },
    anonymized: { type: Boolean, default: false },
    balanceMinor: { type: Number, default: 0, validate: { validator: isSafeInteger, message: "balanceMinor must be a safe integer" } },
    joinedAt: { type: Date, required: true },
    leftAt: { type: Date, default: null },
    leftAtSeq: { type: Number, default: null },
  },
  { _id: true }
);

const splitGroupSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 60 },
    type: { type: String, enum: GROUP_TYPES, required: true, default: "other" },
    icon: { type: String, default: "", maxlength: 16 },
    color: { type: String, default: "indigo", maxlength: 20 },
    currency: { type: String, required: true, default: "INR", match: /^[A-Z]{3}$/ },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    settings: {
      simplifyDebts: { type: Boolean, default: true },
      membersCanAddMembers: { type: Boolean, default: true },
    },
    members: { type: [memberSchema], default: [] },
    ledgerSeq: { type: Number, default: 0, validate: { validator: isSafeInteger } },
    writeSeq: { type: Number, default: 0, validate: { validator: isSafeInteger } },
    lastReconciledSeq: { type: Number, default: 0 },
    lastReconciledAt: { type: Date, default: null },
    // Phase 4 (plan §4.4, §12): VERIFICATION metadata — the latest full
    // reconciliation that was CLEAN and recorded at exactly `sequence`.
    // Written only by a clean run (fenced, conditional on ledgerSeq);
    // failed, unavailable, stale, fenced-out and busy runs never touch it,
    // nor lastReconciledSeq/At (kept in sync; the balances endpoint reads
    // lastReconciledSeq as "verified up to"). reportId: the stored clean
    // report (checkpoint / pre_unlock, Steps 4.4/4.6) or null. A clean
    // run never unlocks: the lock decides what members see.
    lastReconciled: {
      sequence: { type: Number, default: null },
      reportHash: { type: String, default: null },
      reportId: { type: Schema.Types.ObjectId, default: null },
      at: { type: Date, default: null },
    },
    // Phase 4 (financial rules FL-8): internal incident id, public reference,
    // operator identity and related incidents. `lockedBy` stays a free string
    // so locks stored by earlier phases remain valid; lock.service validates
    // every new value. Never taken from a request.
    financialLock: {
      state: { type: String, enum: ["unlocked", "locked"], default: "unlocked" },
      reason: { type: String, default: null },
      incidentId: { type: String, default: null },
      publicRef: { type: String, default: null },
      lockedAt: { type: Date, default: null },
      lockedBy: { type: String, default: null },
      lockedByOperatorId: { type: String, default: null },
      relatedIncidents: {
        type: [
          new Schema(
            {
              incidentId: { type: String, required: true },
              reason: { type: String, required: true },
              at: { type: Date, required: true },
            },
            { _id: false }
          ),
        ],
        default: [],
      },
    },
    expenseCount: { type: Number, default: 0 },
    status: { type: String, enum: GROUP_STATUSES, default: "active" },
    directKey: { type: String, default: null },
  },
  { timestamps: true, collection: "split_groups" }
);

splitGroupSchema.index({ "members.user": 1, status: 1, updatedAt: -1 });
splitGroupSchema.index(
  { directKey: 1 },
  { unique: true, partialFilterExpression: { directKey: { $type: "string" } } }
);
// Phase 4: reconciliation worker selection (oldest-verified groups first)
splitGroupSchema.index({ status: 1, "lastReconciled.at": 1 });
splitGroupSchema.index(
  { "financialLock.state": 1 },
  { partialFilterExpression: { "financialLock.state": "locked" } }
);

const SplitGroup = mongoose.model("SplitGroup", splitGroupSchema);

module.exports = SplitGroup;
module.exports.GROUP_TYPES = GROUP_TYPES;
module.exports.MEMBER_ROLES = MEMBER_ROLES;
module.exports.MEMBER_STATUSES = MEMBER_STATUSES;
module.exports.GROUP_STATUSES = GROUP_STATUSES;
