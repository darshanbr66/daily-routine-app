const mongoose = require("mongoose");

const { Schema } = mongoose;

/**
 * Invite link for a placeholder member (database design §3.13, security
 * §3.6). Only the SHA-256 hash of the token is stored; the token itself
 * is shown once to the member who created it. Single use (conditional
 * update on acceptedAt/revokedAt), 14-day expiry, revocable.
 *
 * TTL: the document is removed 30 days after it expires.
 */
const INVITE_TTL_DAYS = 14;
const INVITE_RETENTION_SECONDS = 30 * 24 * 60 * 60;

const splitInviteSchema = new Schema(
  {
    group: { type: Schema.Types.ObjectId, ref: "SplitGroup", required: true },
    member: { type: Schema.Types.ObjectId, required: true },
    tokenHash: { type: String, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    createdByMember: { type: Schema.Types.ObjectId, required: true },
    expiresAt: { type: Date, required: true },
    acceptedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    acceptedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    emailSends: { type: [{ byMember: Schema.Types.ObjectId, at: Date }], default: [] },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "split_invites" }
);

splitInviteSchema.index({ tokenHash: 1 }, { unique: true });
splitInviteSchema.index({ group: 1, member: 1, acceptedAt: 1, revokedAt: 1 });
splitInviteSchema.index({ expiresAt: 1 }, { expireAfterSeconds: INVITE_RETENTION_SECONDS });

const SplitInvite = mongoose.model("SplitInvite", splitInviteSchema);

module.exports = SplitInvite;
module.exports.INVITE_TTL_DAYS = INVITE_TTL_DAYS;
