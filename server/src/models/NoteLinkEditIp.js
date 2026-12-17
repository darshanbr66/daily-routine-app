const mongoose = require("mongoose");

/**
 * IP address of an anonymous edit made through a public Editor link,
 * kept for abuse investigation only.
 *
 * Stored apart from the activity record on purpose: activity is
 * append-only and permanent, while an IP is personal data that must not
 * be kept longer than needed. MongoDB deletes each document when
 * expiresAt passes (TTL index), and all of a note's documents go when
 * the note is deleted. The activity records themselves are never
 * touched.
 *
 * Never returned by any API, shown in the app or written to logs.
 */
const IP_RETENTION_DAYS = 30;

const noteLinkEditIpSchema = new mongoose.Schema(
  {
    note: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Note",
      required: true,
      index: true,
    },

    link: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "NoteShareLink",
      default: null,
    },

    // The activity records written by this request
    activities: {
      type: [mongoose.Schema.Types.ObjectId],
      ref: "NoteActivity",
      default: [],
    },

    ip: {
      type: String,
      required: true,
    },

    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

noteLinkEditIpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const NoteLinkEditIp = mongoose.model("NoteLinkEditIp", noteLinkEditIpSchema);

module.exports = NoteLinkEditIp;
module.exports.IP_RETENTION_DAYS = IP_RETENTION_DAYS;
