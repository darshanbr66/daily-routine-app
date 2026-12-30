const mongoose = require("mongoose");

/**
 * One user's choice about product announcements. No document, or
 * productUpdates false, means no announcements: they are off until the
 * user asks for them.
 */
const emailPreferenceSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    productUpdates: { type: Boolean, default: false },

    // The latest consent: when, where and to which wording
    consentAt: { type: Date, default: null },
    consentSource: { type: String, default: null },
    consentVersion: { type: String, default: null },
    unsubscribedAt: { type: Date, default: null },

    // Set by a permanent bounce or a spam complaint; never sent to again
    suppressedAt: { type: Date, default: null },
    suppressedReason: { type: String, enum: ["bounce", "complaint", null], default: null },

    // The code last emailed to confirm the account's address
    confirmation: {
      type: new mongoose.Schema(
        {
          email: String,
          codeHash: String,
          sentAt: Date,
          expiresAt: Date,
          attempts: Number,
        },
        { _id: false }
      ),
      default: null,
    },

    // In every announcement's unsubscribe link. It can only unsubscribe
    unsubscribeToken: { type: String, select: false },
  },
  { collection: "email_preferences", timestamps: true }
);

emailPreferenceSchema.index({ user: 1 }, { unique: true });
emailPreferenceSchema.index({ unsubscribeToken: 1 }, { unique: true, sparse: true });
emailPreferenceSchema.index({ productUpdates: 1, _id: 1 });

module.exports = mongoose.model("EmailPreference", emailPreferenceSchema);
