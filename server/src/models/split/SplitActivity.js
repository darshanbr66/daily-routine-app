const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

const { Schema } = mongoose;

/**
 * Immutable activity record (database design §3.8). Holds ObjectIds and
 * field names only: never names or emails (ADR-017), so anonymization
 * never has to rewrite history.
 *
 * Phase 2 adds the membership/ownership actions the design list lacked
 * (member_role_changed, member_renamed, ownership_transferred,
 * invite_created, invite_revoked, group_unarchived, group_deleted).
 */
const ACTIONS = Object.freeze([
  "group_created",
  "group_updated",
  "group_archived",
  "group_unarchived",
  "group_deleted",
  "group_locked",
  "group_unlocked",
  "lock_incident_attached",
  "member_added",
  "member_removed",
  "member_left",
  "member_linked",
  "member_role_changed",
  "member_renamed",
  "member_anonymized",
  "ownership_transferred",
  "invite_created",
  "invite_revoked",
  // later phases
  "expense_created",
  "expense_updated",
  "expense_deleted",
  "expense_restored",
  "expense_flagged",
  "expense_flag_resolved",
  "settlement_recorded",
  "settlement_confirmed",
  "settlement_rejected",
  "settlement_cancelled",
  "receipt_added",
  "receipt_removed",
  "balances_corrected",
  // Phase 6
  "settlement_reminded",
  "invite_emailed",
]);

const splitActivitySchema = new Schema(
  {
    group: { type: Schema.Types.ObjectId, ref: "SplitGroup", default: null },
    actorUser: { type: Schema.Types.ObjectId, ref: "User", default: null },
    actorMember: { type: Schema.Types.ObjectId, default: null },
    action: { type: String, enum: ACTIONS, required: true },
    target: {
      type: { type: String, default: null },
      id: { type: Schema.Types.ObjectId, default: null },
      version: { type: Number, default: null },
    },
    summary: {
      description: { type: String, default: null },
      amountMinor: { type: Number, default: null },
      fromAmountMinor: { type: Number, default: null },
      changedFields: { type: [String], default: undefined },
      from: { type: String, default: null },
      to: { type: String, default: null },
      // lock activities carry only the public reference, never internal incident ids (S5)
      publicRef: { type: String, default: null },
    },
    involvedMembers: { type: [Schema.Types.ObjectId], default: [] },
    sequenceAfter: { type: Number, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "split_activities" }
);

splitActivitySchema.index({ group: 1, createdAt: -1, _id: -1 });
splitActivitySchema.index({ group: 1, involvedMembers: 1, createdAt: -1 });

preventMutation(splitActivitySchema);

const SplitActivity = mongoose.model("SplitActivity", splitActivitySchema);

module.exports = SplitActivity;
module.exports.ACTIONS = ACTIONS;
