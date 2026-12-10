const crypto = require("node:crypto");
const os = require("node:os");

const SplitOutbox = require("../../models/split/SplitOutbox");
const { MAX_ATTEMPTS } = require("../../models/split/SplitOutbox");
const outbox = require("./outbox.service");

/**
 * Outbox worker (backend architecture §6.6; Phase 6.1). Runs on every
 * instance when started, claiming one record at a time with a lease whose
 * expiry uses the DATABASE clock ($$NOW), so instances with skewed clocks
 * can't steal each other's work. Completion is conditional on still
 * holding the lease (`lockedBy`). Failures back off exponentially; after
 * MAX_ATTEMPTS the record is `failed` and kept for inspection
 * (`[split] OUTBOX_FAILED`, no personal data in the log).
 *
 * OFF by default: started from server.js only when SPLIT_SETTLE_ENABLED=true
 * AND SPLIT_OUTBOX_WORKER_ENABLED=true (deployment doc §9).
 */
const LEASE_MS = 60 * 1000;
const INTERVAL_MS = 5 * 1000;
const BACKOFF_BASE_MS = 30 * 1000;
const BACKOFF_MAX_MS = 60 * 60 * 1000;
const owner = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString("hex")}`;

const enabled = () => process.env.SPLIT_SETTLE_ENABLED === "true" && process.env.SPLIT_OUTBOX_WORKER_ENABLED === "true";

const claim = (leaseMs = LEASE_MS) =>
  SplitOutbox.collection.findOneAndUpdate(
    {
      status: { $in: ["pending", "processing"] },
      $expr: {
        $and: [{ $lte: ["$runAt", "$$NOW"] }, { $or: [{ $eq: ["$status", "pending"] }, { $lt: ["$lockedUntil", "$$NOW"] }] }],
      },
    },
    [{ $set: { status: "processing", lockedUntil: { $add: ["$$NOW", leaseMs] }, lockedBy: owner, attempts: { $add: ["$attempts", 1] } } }],
    { sort: { runAt: 1, _id: 1 }, returnDocument: "after" }
  );

const finish = (job) =>
  SplitOutbox.collection.updateOne(
    { _id: job._id, lockedBy: owner, status: "processing" },
    [{ $set: { status: "done", processedAt: "$$NOW", lockedUntil: null, lastError: null, payload: { $setField: { field: "token", input: "$payload", value: "$$REMOVE" } } } }]
  );

const fail = async (job, error) => {
  const message = String((error && (error.code || error.message)) || error).replace(/[A-Za-z0-9+/=_-]{24,}/g, "<redacted>").slice(0, 300);
  const final = job.attempts >= MAX_ATTEMPTS;
  const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(job.attempts, 10));
  await SplitOutbox.collection.updateOne(
    { _id: job._id, lockedBy: owner, status: "processing" },
    final
      ? [{ $set: { status: "failed", lockedUntil: null, lastError: message, processedAt: "$$NOW", payload: { $setField: { field: "token", input: "$payload", value: "$$REMOVE" } } } }]
      : [{ $set: { status: "pending", lockedUntil: null, lastError: message, runAt: { $add: ["$$NOW", delay] } } }]
  );
  if (final) console.error(`[split] OUTBOX_FAILED id=${job._id} type=${job.type} attempts=${job.attempts} error=${message}`);
};

/** Processes up to `limit` due records. @returns {{ done, failed, retried }} */
const runOnce = async ({ limit = 50, leaseMs } = {}) => {
  const tally = { done: 0, failed: 0, retried: 0 };
  for (let i = 0; i < limit; i += 1) {
    const job = await claim(leaseMs);
    if (!job) break;
    if (job.attempts > MAX_ATTEMPTS) {
      await fail({ ...job, attempts: MAX_ATTEMPTS }, new Error("lease expired too often"));
      tally.failed += 1;
      continue;
    }
    try {
      const handler = outbox.handlerFor(job.type);
      if (!handler) throw new Error(`no handler for ${job.type}`);
      await handler(job);
      await finish(job);
      tally.done += 1;
    } catch (error) {
      await fail(job, error);
      if (job.attempts >= MAX_ATTEMPTS) tally.failed += 1;
      else tally.retried += 1;
    }
  }
  return tally;
};

/** At most one receipt cleanup per hour across all instances (dedupe by hour). */
const scheduleCleanup = (now = new Date()) => {
  const hour = now.toISOString().slice(0, 13);
  return SplitOutbox.collection.updateOne(
    { "payload.dedupeKey": `receipt_cleanup:${hour}` },
    { $setOnInsert: { type: "receipt_cleanup", payload: { dedupeKey: `receipt_cleanup:${hour}` }, group: null, runAt: now, status: "pending", attempts: 0, lockedUntil: null, lockedBy: null, lastError: null, processedAt: null, createdAt: now } },
    { upsert: true }
  );
};

let timer = null;
const start = async () => {
  if (!enabled()) return { started: false, reason: "flag_off" };
  if (timer) return { started: true };
  const { supportsTransactions } = require("./transaction");
  if (!(await supportsTransactions())) {
    console.error("[split] OUTBOX_WORKER_DISABLED reason=transactions_unavailable");
    return { started: false, reason: "transactions_unavailable" };
  }
  const tick = async () => {
    try {
      await scheduleCleanup();
      await runOnce();
    } catch (error) {
      console.error(`[split] outbox tick failed: ${String(error && error.message).slice(0, 200)}`);
    }
    const jitter = crypto.randomInt(0, 1000); // money-ok: scheduling jitter, not money
    timer = setTimeout(tick, INTERVAL_MS + jitter);
    if (timer.unref) timer.unref();
  };
  timer = setTimeout(tick, INTERVAL_MS);
  if (timer.unref) timer.unref();
  return { started: true };
};

const stop = () => {
  if (timer) clearTimeout(timer);
  timer = null;
};

module.exports = { start, stop, runOnce, claim, scheduleCleanup, enabled, owner, LEASE_MS };
