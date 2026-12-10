const mongoose = require("mongoose");

const { Schema } = mongoose;

/**
 * In-app notification (database design §3.11; Phase 6). Not a financial
 * record: it points at an activity record and is rendered at read time
 * (current names; amounts only while the group's figures are visible),
 * so it stores no names, emails or amounts. TTL 180 days; deleted on
 * account anonymization. `source` (outbox id + recipient) makes outbox
 * retries idempotent.
 */
const RETENTION_SECONDS = 180 * 24 * 60 * 60;

const schema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, required: true, maxlength: 40 },
    group: { type: Schema.Types.ObjectId, default: null },
    activity: { type: Schema.Types.ObjectId, default: null },
    settlement: { type: Schema.Types.ObjectId, default: null },
    source: { type: String, required: true, maxlength: 80 },
    readAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "split_notifications" }
);

schema.index({ user: 1, readAt: 1, createdAt: -1 });
schema.index({ user: 1, createdAt: -1, _id: -1 });
schema.index({ source: 1, user: 1 }, { unique: true });
schema.index({ createdAt: 1 }, { expireAfterSeconds: RETENTION_SECONDS });

module.exports = mongoose.model("SplitNotification", schema);
