const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

/**
 * A superseded title/content of a note.
 *
 * The current text lives on the Note itself; a version is written only
 * when that text is replaced, so nothing is stored twice. Together with
 * the note they form the full history: revisions 0..note.revision.
 */
const noteVersionSchema = new mongoose.Schema(
  {
    note: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Note",
      required: true,
    },

    revision: {
      type: Number,
      required: true,
    },

    title: {
      type: String,
      default: "",
    },

    content: {
      type: String,
      default: "",
    },

    // Who wrote this revision. Null for revisions saved before
    // authors were recorded.
    author: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    authorName: {
      type: String,
      default: null,
    },

    // "shared_link": written through a public Editor link without an
    // account (author is null). Null for older revisions and accounts.
    authorType: {
      type: String,
      enum: ["user", "shared_link", null],
      default: null,
    },

    // When this revision was saved (not when it was archived)
    savedAt: {
      type: Date,
      default: null,
    },

    // Set when this revision was produced by restoring an older one
    restoredFrom: {
      type: Number,
      default: null,
    },
  },
  {
    timestamps: { createdAt: "archivedAt", updatedAt: false },
  }
);

// One snapshot per revision; also the list/lookup index
noteVersionSchema.index({ note: 1, revision: -1 }, { unique: true });

preventMutation(noteVersionSchema);

module.exports = mongoose.model("NoteVersion", noteVersionSchema);
