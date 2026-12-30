const mongoose = require("mongoose");

/**
 * pending    not tried yet
 * sending    claimed by the job, the email is on its way
 * retry      not accepted so far; tried again at nextAttemptAt
 * sent       the email provider accepted it
 * failed     refused for good, or too many attempts
 * bounced    accepted, then returned by the recipient's mail server
 * unknown    may have been accepted but the answer was lost; never sent again
 * skipped    the person could no longer receive it when its turn came
 * cancelled  the announcement was cancelled first
 */
const STATUSES = Object.freeze([
  "pending",
  "sending",
  "retry",
  "sent",
  "failed",
  "bounced",
  "unknown",
  "skipped",
  "cancelled",
]);
const OPEN_STATUSES = Object.freeze(["pending", "sending", "retry"]);

/** One announcement to one person. The unique index prevents a second one. */
const announcementDeliverySchema = new mongoose.Schema(
  {
    announcement: { type: mongoose.Schema.Types.ObjectId, ref: "Announcement", required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    status: { type: String, enum: STATUSES, default: "pending" },
    attempts: { type: Number, default: 0 },
    firstAttemptAt: { type: Date, default: null },
    lastAttemptAt: { type: Date, default: null },
    nextAttemptAt: { type: Date, default: null },
    // An earlier attempt may have been accepted: see deliveryJob.js
    maybeAccepted: { type: Boolean, default: false },
    sentAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    complainedAt: { type: Date, default: null },
    providerId: { type: String, default: null },
    // Masked: no addresses or credentials
    lastError: { type: String, default: null, maxlength: 400 },
  },
  { collection: "announcement_deliveries" }
);

announcementDeliverySchema.index({ announcement: 1, user: 1 }, { unique: true });
announcementDeliverySchema.index({ announcement: 1, status: 1, nextAttemptAt: 1 });
announcementDeliverySchema.index({ status: 1, lastAttemptAt: 1 });
// How much of the hourly and daily limits is used
announcementDeliverySchema.index({ lastAttemptAt: 1 });

module.exports = mongoose.model("AnnouncementDelivery", announcementDeliverySchema);
module.exports.STATUSES = STATUSES;
module.exports.OPEN_STATUSES = OPEN_STATUSES;
