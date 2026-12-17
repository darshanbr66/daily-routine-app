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
  // Public links ("Anyone with the link")
  "link_created",
  "link_permission_changed",
  "link_attachments_changed",
  "link_expiry_changed",
  "link_revoked",
];

/**
 * user        -> a signed-in, active account (actor = its id)
 * shared_link -> someone who opened a public Editor link without
 *                signing in. Anonymous: there is no account, so actor
 *                is null and the name is always "Shared-link editor".
 */
const ACTOR_TYPES = ["user", "shared_link"];

/**
 * One audit record per successful change to a note or its sharing.
 *
 * Written only by the server, after the change it describes has been
 * saved, with the actor taken from the authenticated session. There is
 * no API to change or delete a record.
 *
 * Records written before actorType existed have no value: they are all
 * from signed-in accounts ("user").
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

    // Public link the change was made through, or the link that was
    // created/changed/revoked
    link: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "NoteShareLink",
      default: null,
    },

    actorType: {
      type: String,
      enum: ACTOR_TYPES,
      default: "user",
    },

    // Required for accounts; null for anonymous shared-link editors
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      required: [
        function actorRequired() {
          return this.actorType !== "shared_link";
        },
        "An account is required for this activity.",
      ],
    },

    /**
     * Anonymous public-link edits only: what the request said about the
     * device (from the User-Agent) and an approximate location (null:
     * no local IP database). Coarse on purpose, never proof of identity.
     * The IP is not stored here: see NoteLinkEditIp (time-limited).
     * Shown to the note owner only.
     */
    client: {
      type: {
        deviceType: { type: String, default: null },
        os: { type: String, default: null },
        osVersion: { type: String, default: null },
        browser: { type: String, default: null },
        browserVersion: { type: String, default: null },
        location: {
          type: {
            city: { type: String, default: null },
            region: { type: String, default: null },
            country: { type: String, default: null },
          },
          default: null,
        },
      },
      default: undefined,
      _id: false,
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
module.exports.ACTOR_TYPES = ACTOR_TYPES;
