const mongoose = require("mongoose");

const STATUSES = Object.freeze([
  "draft",
  "scheduled",
  "sending",
  "paused",
  "completed",
  "cancelled",
]);

const announcementSchema = new mongoose.Schema(
  {
    subject: { type: String, default: "", maxlength: 150 },
    preheader: { type: String, default: "", maxlength: 200 },

    // Checked and cleaned by services/announcements/blocks.js
    blocks: { type: [mongoose.Schema.Types.Mixed], default: [] },

    audience: {
      type: { type: String, enum: ["all", "selected"], default: "all" },
      users: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    },

    status: { type: String, enum: STATUSES, default: "draft" },
    scheduledAt: { type: Date, default: null },

    // The exact email, fixed when it is scheduled
    email: {
      type: new mongoose.Schema({ html: String, text: String }, { _id: false }),
      default: null,
      select: false,
    },

    startedAt: { type: Date, default: null },
    // Every recipient has a delivery record
    recipientsReady: { type: Boolean, default: false },
    completedAt: { type: Date, default: null },

    // Why the job paused it; empty when an administrator did
    pauseReason: { type: String, default: "", maxlength: 300 },
    // The provider's daily limit was reached: nothing is tried before this
    waitingUntil: { type: Date, default: null },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  },
  { collection: "announcements", timestamps: true, minimize: false }
);

announcementSchema.index({ status: 1, scheduledAt: 1 });
announcementSchema.index({ createdAt: -1 });

module.exports = mongoose.model("Announcement", announcementSchema);
module.exports.STATUSES = STATUSES;
