const mongoose = require("mongoose");

const noteSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150,
    },

    content: {
      type: String,
      default: "",
      trim: true,
    },

    category: {
      type: String,
      enum: [
        "personal",
        "work",
        "study",
        "ideas",
        "other",
      ],
      default: "personal",
    },

    color: {
      type: String,
      default: "#FFFFFF",
    },

    isPinned: {
      type: Boolean,
      default: false,
    },

    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    /**
     * Optimistic-concurrency counter for title/content. Bumped on every
     * saved title/content change; a save based on an older revision is
     * rejected instead of overwriting. Notes created before this field
     * existed have no value and count as revision 0.
     */
    revision: {
      type: Number,
      default: 0,
    },

    /**
     * Who wrote the current title/content (snapshot of the name, so the
     * history stays readable if the account is renamed or removed).
     */
    lastEditedBy: {
      user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
      name: {
        type: String,
        default: null,
      },
      // "shared_link" when written through a public Editor link
      // without an account (user is then null)
      actorType: {
        type: String,
        enum: ["user", "shared_link", null],
        default: null,
      },
    },

    // When the current title/content was saved (updatedAt also moves on
    // attachment, colour, pin and category changes)
    contentUpdatedAt: {
      type: Date,
      default: null,
    },

    // Set when the current title/content came from restoring a version
    restoredFrom: {
      type: Number,
      default: null,
    },

    /**
     * Uploaded documents (stored in GridFS)
     */
    attachments: {
      type: [
        {
          fileId: {
            type: mongoose.Schema.Types.ObjectId,
            required: true,
          },
          filename: {
            type: String,
            required: true,
          },
          mimeType: {
            type: String,
            default: "application/octet-stream",
          },
          size: {
            type: Number,
            default: 0,
          },
          uploadedAt: {
            type: Date,
            default: Date.now,
          },
        },
      ],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

// Notes list: a user's notes, pinned first, newest first
noteSchema.index({ user: 1, isPinned: -1, updatedAt: -1 });

module.exports = mongoose.model(
  "Note",
  noteSchema
);