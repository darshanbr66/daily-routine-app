const mongoose = require("mongoose");

const { Schema } = mongoose;

/**
 * Per-user receipt storage counter (security §6.4: 100 MB per user).
 * Changed only by conditional $inc inside the receipt attach/remove
 * transactions, so concurrent uploads serialize on this document and the
 * quota can never be exceeded. `_id` is the user id (cleared/removed by
 * anonymization in Phase 6).
 */
const splitReceiptQuotaSchema = new Schema(
  {
    _id: { type: Schema.Types.ObjectId, required: true },
    bytes: {
      type: Number,
      default: 0,
      validate: { validator: (v) => Number.isSafeInteger(v) && v >= 0, message: "bytes must be a safe integer ≥ 0." },
    },
  },
  { collection: "split_receipt_quotas", versionKey: false }
);

module.exports = mongoose.model("SplitReceiptQuota", splitReceiptQuotaSchema);
