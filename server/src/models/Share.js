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
          /**
           * Set when the owner picked a registered user from search.
           * Typed emails are never linked to an account here.
           */
          user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
          },
          addedAt: {
            type: Date,
            default: Date.now,
          },
        },
      ],
      default: [],
    },

    /**
     * view -> read-only (default; links created before this field
     *         existed have no value and stay read-only)
     * edit -> recipients can edit title/content and manage attachments
     */
    permission: {
      type: String,
      enum: ["view", "edit"],
      default: "view",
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
shareSchema.index({ "recipients.user": 1 });

module.exports = mongoose.model("Share", shareSchema);
