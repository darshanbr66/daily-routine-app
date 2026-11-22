const mongoose = require("mongoose");

/**
 * One-time email codes for non-app recipients
 * of restricted shares. Auto-deleted by TTL index.
 */
const shareOtpSchema = new mongoose.Schema(
  {
    share: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Share",
      required: true,
      index: true,
    },

    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },

    codeHash: {
      type: String,
      required: true,
    },

    attempts: {
      type: Number,
      default: 0,
    },

    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

// MongoDB removes documents once expiresAt passes
shareOtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("ShareOtp", shareOtpSchema);
