const mongoose = require("mongoose");

const { Schema } = mongoose;

/**
 * Permanent, compact idempotency record (database design §3.7, ADR-015).
 *
 *   _id: 16 bytes = first 128 bits of SHA-256(userId + ":" + key)
 *   f:   16 bytes = first 128 bits of SHA-256(request fingerprint)
 *   r:   { t: resource type, id: resource id, v: version, s: HTTP status }
 *
 * Only the _id index, no timestamps, no TTL, never deleted. It holds no
 * user id, group id or request content, so it carries no personal data.
 */
const RESOURCE_TYPES = Object.freeze({ expense: 1, personalExpense: 2, settlement: 3, member: 4, group: 5, receipt: 6 });

const splitIdempotencyKeySchema = new Schema(
  {
    _id: { type: Buffer, required: true },
    f: { type: Buffer, required: true },
    r: {
      t: { type: Number, required: true },
      id: { type: Schema.Types.ObjectId, required: true },
      v: { type: Number, default: 0 },
      s: { type: Number, required: true },
    },
  },
  { collection: "split_idempotency_keys", versionKey: false, autoIndex: true }
);

const SplitIdempotencyKey = mongoose.model("SplitIdempotencyKey", splitIdempotencyKeySchema);

module.exports = SplitIdempotencyKey;
module.exports.RESOURCE_TYPES = RESOURCE_TYPES;
