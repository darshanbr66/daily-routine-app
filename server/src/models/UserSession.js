const mongoose = require("mongoose");

const userSessionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    refreshTokenHash: {
      type: String,
      required: true,
      index: true,
    },

    /**
     * The token this session had before its last rotation. Accepted for
     * a short grace period (another tab refreshing at the same moment);
     * presented later it means the token was copied: the session is
     * revoked. Sparse: sessions that never rotated have none.
     */
    previousRefreshTokenHash: {
      type: String,
      default: undefined,
      index: { sparse: true },
    },

    rotatedAt: {
      type: Date,
      default: null,
    },

    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },

    userAgent: {
      type: String,
      default: "",
    },

    ipAddress: {
      type: String,
      default: "",
    },

    isRevoked: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model(
  "UserSession",
  userSessionSchema
);