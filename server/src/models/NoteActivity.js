const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

const ACTIVITY_ACTIONS = [
  "note_created",
  "title_changed",
  "content_changed",
  "category_changed",
  "color_changed",
  "pin_changed",
  "attachment_uploaded",
  "attachment_deleted",
  "attachment_replaced",
  "version_restored",
  "share_created",
  "share_access_changed",
  "share_permission_changed",
  "share_attachments_changed",
  "share_expiry_changed",
  "recipient_added",
  "recipient_removed",
  "share_revoked",
];

/**
 * One audit record per successful change to a note or its sharing.
 *
 * Written only by the server, after the change it describes has been
 * saved, with the actor taken from the authenticated session. There is
 * no API to change or delete a record.
 */
const noteActivitySchema = new mongoose.Schema(
  {
    note: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Note",
      required: true,
    },

    // Share the change was made through, or the share that was changed
    share: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Share",
      default: null,
    },

    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    // Name at the time of the change
    actorName: {
      type: String,
      required: true,
    },

    action: {
      type: String,
      enum: ACTIVITY_ACTIONS,
      required: true,
    },

    field: {
      type: String,
      default: null,
    },

    // Short values only (title, category, colour, filename, setting).
    // Note content is never copied here: see fromRevision/toRevision.
    from: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    to: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    // Content changes / restores: the note revisions before and after
    fromRevision: {
      type: Number,
      default: null,
    },

    toRevision: {
      type: Number,
      default: null,
    },

    // Extra details (file size/type, recipient, restored revision, ...)
    meta: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    minimize: true,
  }
);

// Newest-first, paginated per note
noteActivitySchema.index({ note: 1, createdAt: -1, _id: -1 });

preventMutation(noteActivitySchema);

const NoteActivity = mongoose.model("NoteActivity", noteActivitySchema);

module.exports = NoteActivity;
module.exports.ACTIVITY_ACTIONS = ACTIVITY_ACTIONS;
