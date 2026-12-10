const mongoose = require("mongoose");

const { Schema } = mongoose;

/**
 * Worker lease (phase-4 plan §4.6, S2; database design §3.10c).
 * `_id` names the job ("reconcile:<groupId>"). `fence` only ever grows: a
 * new holder gets fence + 1, so any write a former holder attempts with its
 * old fence fails. Expiry is compared with the DATABASE clock ($$NOW) only.
 *
 * No TTL index: a deleted lease would restart fences at 1. All writes go
 * through services/split/leases.js (raw pipeline updates using $$NOW).
 */
const splitJobLeaseSchema = new Schema(
  {
    _id: { type: String, required: true },
    owner: { type: String, required: true },
    fence: { type: Number, required: true, min: 1 },
    expiresAt: { type: Date, required: true },
    acquiredAt: { type: Date, required: true },
    renewedAt: { type: Date, default: null },
    // random per acquisition: tells an acquirer whether its attempt took the lease
    token: { type: String, default: null },
  },
  { collection: "split_job_leases", versionKey: false }
);

module.exports = mongoose.model("SplitJobLease", splitJobLeaseSchema);
