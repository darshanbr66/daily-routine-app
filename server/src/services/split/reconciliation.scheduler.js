const SplitGroup = require("../../models/split/SplitGroup");
const leases = require("./leases");
const reconciliation = require("./reconciliation.service");
const { isSplitEnabled, isReconcileWorkerEnabled } = require("../../utils/split/flags");

/**
 * Scheduled reconciliation worker (phase-4 plan §4.6, §7, P2, P14, R2, S2;
 * Step 4.5). One per process; any number of processes may run it.
 *
 * OFF BY DEFAULT. It starts only when ALL hold:
 *   - SPLIT_SETTLE_ENABLED=true
 *   - SPLIT_RECONCILE_WORKER_ENABLED=true   (default off; deployment doc)
 *   - the snapshot probe passes at start-up (R2: otherwise the worker stays
 *     disabled and logs [split] RECONCILE_WORKER_DISABLED — fail closed)
 * Both flags are re-read on every tick, so switching either off stops new
 * runs without a restart.
 *
 * Every 5 minutes (± 30 s jitter) it picks up to 20 due groups, oldest
 * first: status active/archived and (never reconciled, or ledgerSeq >
 * lastReconciled.sequence, or lastReconciled.at older than 24 h by the
 * DATABASE clock). For each: acquire the group's lease (skip if held),
 * renew it every 30 s, reconcile in a snapshot (the run aborts as soon as
 * a renewal fails), then record the result in a transaction whose first
 * write is the fence (leases.fenceWrite) — so a worker that lost its lease
 * records nothing: no report, checkpoint, lastReconciled or lock.
 *
 * Nothing here unlocks a group. In-request locks (write-path or read-path
 * failures) don't use leases.
 */
const INTERVAL_MS = 5 * 60 * 1000;
const JITTER_MS = 30 * 1000;
const BATCH = 20;
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** Due groups, oldest verification first (never-reconciled groups first). */
const selectDueGroups = async (limit = BATCH) => {
  const rows = await SplitGroup.find(
    {
      status: { $in: ["active", "archived"] },
      $or: [
        { "lastReconciled.at": null },
        { $expr: { $gt: ["$ledgerSeq", { $ifNull: ["$lastReconciled.sequence", -1] }] } },
        { $expr: { $lt: ["$lastReconciled.at", { $subtract: ["$$NOW", STALE_AFTER_MS] }] } },
      ],
    },
    { _id: 1 }
  )
    .sort({ "lastReconciled.at": 1, _id: 1 })
    .limit(limit)
    .lean();
  return rows.map((row) => String(row._id));
};

/**
 * One leased, fenced reconciliation of one group.
 * @param options  tests only: { owner, renewMs, leaseMs, hooks, beforeRecord(lease) }
 * @returns {{ outcome, ... }}  outcome: "lease_held" | "lease_lost" |
 *   "unavailable" | "skipped" | recordResult's outcomes
 */
const runGroup = async (groupId, { owner = leases.OWNER, renewMs = leases.RENEW_MS, leaseMs = leases.LEASE_MS, hooks, beforeRecord } = {}) => {
  const lease = await leases.acquire(leases.reconcileLeaseId(groupId), { owner, leaseMs });
  if (!lease) return { outcome: "lease_held" };
  let lost = false;
  const timer = setInterval(() => {
    leases
      .renew(lease, { leaseMs })
      .then((ok) => {
        if (!ok) lost = true;
      })
      .catch(() => {
        lost = true;
      });
  }, renewMs);
  if (timer.unref) timer.unref();
  try {
    const run = await reconciliation.reconcileGroup(groupId, { shouldAbort: () => lost, hooks });
    if (lost) {
      console.error(`[split] RECONCILE_LEASE_LOST group=${groupId} fence=${lease.fence}`);
      return { outcome: "lease_lost" };
    }
    if (run.status !== "clean" && run.status !== "failed") return { outcome: run.status, reason: run.reason };
    if (beforeRecord) await beforeRecord(lease);
    return await reconciliation.recordResult(run, {
      fence: (session) => leases.fenceWrite(session, lease),
      worker: { owner: lease.owner, fence: lease.fence },
    });
  } finally {
    clearInterval(timer);
    if (!lost) await leases.release(lease).catch(() => {});
  }
};

/** One tick: reconcile every due group in turn. */
const runOnce = async (options = {}) => {
  const results = [];
  for (const groupId of await selectDueGroups(options.limit)) {
    try {
      results.push({ groupId, ...(await runGroup(groupId, options)) });
    } catch (error) {
      console.error(`[split] RECONCILE_RUN_ERROR group=${groupId}: ${error.message}`);
      results.push({ groupId, outcome: "error" });
    }
  }
  return results;
};

let state = { started: false, timer: null, running: false };

const scheduleNext = () => {
  const delay = INTERVAL_MS + Math.round((Math.random() * 2 - 1) * JITTER_MS); // money-ok: timer jitter in milliseconds, not a money value
  state.timer = setTimeout(tick, delay);
  if (state.timer.unref) state.timer.unref();
};

async function tick() {
  if (!state.started) return;
  if (!state.running && isSplitEnabled() && isReconcileWorkerEnabled()) {
    state.running = true;
    try {
      await runOnce();
    } catch (error) {
      console.error(`[split] RECONCILE_TICK_ERROR: ${error.message}`);
    } finally {
      state.running = false;
    }
  }
  if (state.started) scheduleNext();
}

/**
 * Starts the worker if (and only if) both flags are on and the snapshot
 * probe passes. @returns {{ started: boolean, reason? }}
 */
const start = async ({ probe = reconciliation.probeSnapshot } = {}) => {
  if (state.started) return { started: true };
  if (!isSplitEnabled()) return { started: false, reason: "split_disabled" };
  if (!isReconcileWorkerEnabled()) return { started: false, reason: "worker_disabled" };
  const probed = await probe();
  if (!probed || !probed.ok) {
    console.error(`[split] RECONCILE_WORKER_DISABLED reason=${(probed && probed.reason) || "probe_failed"}`);
    return { started: false, reason: "snapshot_probe_failed" };
  }
  state = { started: true, timer: null, running: false };
  console.log(`[split] reconciliation worker started owner=${leases.OWNER}`);
  scheduleNext();
  return { started: true };
};

const stop = () => {
  if (state.timer) clearTimeout(state.timer);
  state = { started: false, timer: null, running: false };
};

const isStarted = () => state.started;

module.exports = { start, stop, isStarted, runOnce, runGroup, selectDueGroups, INTERVAL_MS, BATCH };
