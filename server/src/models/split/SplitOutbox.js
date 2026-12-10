const mongoose = require("mongoose");

const { Schema } = mongoose;

/**
 * Transactional outbox (database design §3.9, ADR-016; Phase 6).
 * Records are written inside the same transaction as the change that
 * causes them, then processed by `outbox.worker.js` (off by default:
 * SPLIT_OUTBOX_WORKER_ENABLED). Handlers are idempotent; a record is
 * claimed with a database-clock lease. `done` records expire after 14
 * days; `failed` records (after 8 attempts) are kept for inspection.
 *
 * Types:
 *   notify               { activity }            → in-app notifications for an activity record
 *   email                { kind, user | to, … }  → one email (opt-in checked at send time, C14)
 *   settlement_reminder  { settlement, n }       → reminder 3/7/30 days after recording; never changes state
 *   receipt_cleanup      {}                      → removes pending receipt files older than 24 h
 */
const TYPES = Object.freeze(["notify", "email", "settlement_reminder", "receipt_cleanup"]);
const STATUSES = Object.freeze(["pending", "processing", "done", "failed"]);
const DONE_TTL_SECONDS = 14 * 24 * 60 * 60;
const MAX_ATTEMPTS = 8;

const schema = new Schema(
  {
    type: { type: String, enum: TYPES, required: true },
    payload: { type: Schema.Types.Mixed, default: {} },
    group: { type: Schema.Types.ObjectId, default: null },
    runAt: { type: Date, required: true },
    status: { type: String, enum: STATUSES, default: "pending" },
    attempts: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
    lockedBy: { type: String, default: null },
    lastError: { type: String, default: null, maxlength: 300 },
    processedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "split_outbox", minimize: false }
);

schema.index({ status: 1, runAt: 1, lockedUntil: 1 });
schema.index({ processedAt: 1 }, { expireAfterSeconds: DONE_TTL_SECONDS, partialFilterExpression: { status: "done" } });
schema.index({ group: 1, type: 1 });
// handler-created jobs (emails per recipient, hourly cleanup) are created at most once
schema.index({ "payload.dedupeKey": 1 }, { unique: true, partialFilterExpression: { "payload.dedupeKey": { $type: "string" } } });

const SplitOutbox = mongoose.model("SplitOutbox", schema);
module.exports = SplitOutbox;
module.exports.TYPES = TYPES;
module.exports.MAX_ATTEMPTS = MAX_ATTEMPTS;
