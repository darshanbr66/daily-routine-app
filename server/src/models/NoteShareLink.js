const mongoose = require("mongoose");

/**
 * A public link to a note ("Anyone with the link"), with Viewer or
 * Editor permission. Opening it needs no account, login or code.
 *
 * The link's secret is never stored: only its SHA-256 hash
 * (tokenHash). The plain token is returned once, when the link is
 * created, and lives only in the URL the owner copies. A database leak
 * therefore can't be turned into working links.
 *
 * One active link per note (partial unique index). Revoking keeps the
 * document (status "revoked") so audit records that point at it stay
 * meaningful; it can never become active again.
 *
 * Separate from Share, which keeps the existing "Only people I add"
 * sharing, its invitations and its older view-only links unchanged.
 */
const noteShareLinkSchema = new mongoose.Schema(
  {
    note: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Note",
      required: true,
    },

    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    // sha256(token), hex. The token itself is never stored.
    tokenHash: {
      type: String,
      required: true,
      unique: true,
    },

    // Last 4 characters of the token, so the owner can tell links apart
    hint: {
      type: String,
      default: "",
    },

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

    status: {
      type: String,
      enum: ["active", "revoked"],
      default: "active",
    },

    revokedAt: {
      type: Date,
      default: null,
    },

    opens: {
      type: Number,
      default: 0,
    },

    lastOpenedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Owner's list of a note's links, newest first
noteShareLinkSchema.index({ note: 1, createdAt: -1 });

// At most one active link per note
noteShareLinkSchema.index(
  { note: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "active" },
    name: "one_active_link_per_note",
  }
);

module.exports = mongoose.model("NoteShareLink", noteShareLinkSchema);
