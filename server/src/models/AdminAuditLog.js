const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

const ACTIONS = Object.freeze([
  "user.status",
  "user.role",
  "user.sessions_revoked",
  "note.viewed",
  "announcement.created",
  "announcement.edited",
  "announcement.deleted",
  "announcement.test_sent",
  "announcement.scheduled",
  "announcement.unscheduled",
  "announcement.paused",
  "announcement.resumed",
  "announcement.cancelled",
]);

/**
 * What administrators did. Append-only. Never holds note text, email
 * bodies, tokens, codes or passwords.
 */
const adminAuditLogSchema = new mongoose.Schema(
  {
    actor: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    action: { type: String, enum: ACTIONS, required: true },
    targetType: { type: String, enum: ["user", "note", "announcement"], required: true },
    targetId: { type: mongoose.Schema.Types.ObjectId, required: true },

    // The account concerned, for users and their notes
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },

    // An announcement's subject, readable after a draft is deleted
    targetName: { type: String, default: "", maxlength: 200 },

    before: { type: String, default: "", maxlength: 200 },
    after: { type: String, default: "", maxlength: 200 },
    reason: { type: String, default: "", maxlength: 300 },
  },
  { collection: "admin_audit_logs", timestamps: { createdAt: true, updatedAt: false } }
);

adminAuditLogSchema.index({ createdAt: -1, _id: -1 });
adminAuditLogSchema.index({ targetId: 1, createdAt: -1 });
adminAuditLogSchema.index({ actor: 1, createdAt: -1 });
adminAuditLogSchema.index({ action: 1, createdAt: -1 });

preventMutation(adminAuditLogSchema);

module.exports = mongoose.model("AdminAuditLog", adminAuditLogSchema);
module.exports.ACTIONS = ACTIONS;
