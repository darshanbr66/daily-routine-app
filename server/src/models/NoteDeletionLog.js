const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

/**
 * Minimal record that a note was permanently deleted, and by whom.
 *
 * Deliberately holds no title, content, filenames or names: the note's
 * versions and activity are deleted with it, and this record must not
 * keep any of that. It does link two account ids to an event, so it is
 * personal data: kept for DELETION_LOG_RETENTION_DAYS, then removed by
 * MongoDB (TTL index). If accounts can ever be deleted, erase or
 * anonymise their records here too.
 */
const DELETION_LOG_RETENTION_DAYS = 365;

const noteDeletionLogSchema = new mongoose.Schema(
  {
    note: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },

    owner: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },

    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },

    action: {
      type: String,
      enum: ["note_deleted"],
      default: "note_deleted",
    },

    deletedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    versionKey: false,
  }
);

noteDeletionLogSchema.index(
  { deletedAt: 1 },
  { expireAfterSeconds: DELETION_LOG_RETENTION_DAYS * 24 * 60 * 60 }
);
noteDeletionLogSchema.index({ note: 1 });
noteDeletionLogSchema.index({ owner: 1, deletedAt: -1 });

preventMutation(noteDeletionLogSchema);

const NoteDeletionLog = mongoose.model(
  "NoteDeletionLog",
  noteDeletionLogSchema
);

module.exports = NoteDeletionLog;
module.exports.DELETION_LOG_RETENTION_DAYS = DELETION_LOG_RETENTION_DAYS;
