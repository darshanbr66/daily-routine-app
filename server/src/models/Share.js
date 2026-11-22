const mongoose = require("mongoose");

/**
 * A share link for a note.
 * One share per note; deleting it ("stop sharing") kills the link.
 */
const shareSchema = new mongoose.Schema(
  {
    token: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },

    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    note: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Note",
      required: true,
      unique: true,
    },

    /**
     * public     -> anyone with the link
     * restricted -> only listed emails (app login or email code)
     */
    access: {
      type: String,
      enum: ["public", "restricted"],
      default: "public",
    },

    recipients: {
      type: [
        {
          email: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
          },
          addedAt: {
            type: Date,
            default: Date.now,
          },
        },
      ],
      default: [],
    },

    includeAttachments: {
      type: Boolean,
      default: true,
    },

    expiresAt: {
      type: Date,
      default: null,
    },

    views: {
      type: Number,
      default: 0,
    },

    lastViewedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

shareSchema.index({ "recipients.email": 1 });

module.exports = mongoose.model("Share", shareSchema);
