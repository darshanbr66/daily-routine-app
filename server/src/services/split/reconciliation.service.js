const mongoose = require("mongoose");

const SplitGroup = require("../../models/split/SplitGroup");
const SplitExpense = require("../../models/split/SplitExpense");
const SplitLedgerEntry = require("../../models/split/SplitLedgerEntry");
const SplitReconciliationReport = require("../../models/split/SplitReconciliationReport");
const { runFinanceTransaction } = require("./transaction");
const { SplitError } = require("../../utils/split/SplitError");
const lockService = require("./lock.service");
const { createReconciler } = require("./reconciliationCore");
const { canonicalize, domainHash, CONTEXTS } = require("./canonical");
const SplitLedgerCheckpoint = require("../../models/split/SplitLedgerCheckpoint");
const checkpointRules = require("./checkpoint");

/**
 * Reconciliation — snapshot loader and result recorder (phase-4 plan
 * §4.3–§4.6, §7; Step 4.3).
 *
 * LOADING. One MongoDB snapshot session reads the group, its expenses,
 * checkpoints, recovery actions and (streamed, in sequence order) every
 * ledger entry at ONE cluster time: no transaction (no 60 s limit), no
 * write gate, no conflicts with writers, and nothing committed after the
 * snapshot is visible. The pure core (reconciliationCore.js) does every
 * check.
 *
 * FAIL CLOSED. If a snapshot can't be opened or held (standalone server,
 * SnapshotTooOld, a run longer than the window, any read error, the
 * snapshot time moving between reads, an internal error in the core), the
 * run returns status "unavailable" with no result and NOTHING can be
 * recorded: no lock, no report, no lastReconciled. `probeSnapshot()` performs the same check on
 * demand (scripts/split-reconcile.js --probe); the worker (Step 4.5) stays
 * disabled while it fails (R2).
 *
 * RECORDING (`recordResult`). One transaction whose first step is the
 * caller's fence (the worker's lease check, Step 4.5; scripts and tests
 * pass none) and whose group writes are all conditional on the
 * snapshot's ledgerSeq, so a result for an older ledger is never
 * recorded ("stale"):
 *   clean  → lastReconciled { sequence, reportHash, reportId: null, at }
 *            (+ lastReconciledSeq/At). Never unlocks (§7).
 *   failed → lock with a new incident (reason from the core), or attach
 *            the incident to the existing lock; append the `failure`
 *            report (incidentId, publicRef). Verification metadata
 *            (lastReconciled, lastReconciledSeq/At) is NEVER touched by a
 *            failure: it means "the ledger was verified clean up to here".
 *   duplicate → nothing written: the identical failure is already stored
 *            for this sequence (same reportHash), or — while the group is
 *            still locked — the latest failure at this sequence has the same
 *            body apart from writeSeq (the lock and non-financial writes
 *            bump writeSeq; the body binds the findings, vectors and digests
 *            of every record examined, see reconciliationCore).
 * stale / fenced_out / busy / not_recordable → nothing written at all.
 *
 * CHECKPOINTS (plan §4.5, S1; Step 4.4). A clean run creates a checkpoint
 * when ≥ CHECKPOINT_INTERVAL (500) entries were added since the latest
 * checkpoint (from sequence 0 when there is none), in the SAME transaction
 * as its clean recording, in the plan's order: (a) the fence, (b) the group
 * update conditional on { _id, ledgerSeq: sequence }, (c) the `checkpoint`
 * report with the run's reportHash, (d) the checkpoint referencing that
 * reportId and reportHash (the models validate both, including the link).
 * Any mismatch aborts everything. A checkpoint is created ONLY with a fence:
 * without one (scripts, tests, everything before the Step 4.5 lease worker)
 * a due checkpoint is reported as { created: false, reason: "fence_required" }
 * and nothing about it is written. Not on a locked group
 * ("group_locked"); never unlocks. The result's text and hash are checked
 * against its body first, so an altered result is never recorded.
 * There is no HTTP route for any of this.
 */
const SNAPSHOT_WINDOW_MS = 300 * 1000;
const DEFAULT_MAX_DURATION_MS = 240 * 1000; // finish well inside the snapshot window
const SNAPSHOT_ERROR_CODES = new Set([239, 246]); // SnapshotTooOld, SnapshotUnavailable

const oid = (id) => new mongoose.Types.ObjectId(String(id));

class ReconcileUnavailable extends Error {
  constructor(reason, cause) {
    super(`reconciliation unavailable: ${reason}`);
    this.reason = reason;
    this.cause = cause;
  }
}

const classifyLoadError = (error) => {
  if (error instanceof ReconcileUnavailable) return error.reason;
  if (error && SNAPSHOT_ERROR_CODES.has(error.code)) return "snapshot_too_old";
  if (error && /snapshot|readConcern|replica set|atClusterTime/i.test(String(error.message))) return "snapshot_unsupported";
  return "read_failed";
};

/** Optional raw collections that later steps fill (checkpoints: 4.4; recovery actions: 4.6). */
const readOptional = (name, groupId, session) =>
  mongoose.connection
    .collection(name)
    .find({ group: oid(groupId) }, { session })
    .toArray();

/**
 * Read-only check that snapshot reads work here: a snapshot session pins
 * one cluster time across reads of two collections.
 * @returns {{ ok: true } | { ok: false, reason }}
 */
const probeSnapshot = async () => {
  let session;
  try {
    session = await mongoose.startSession({ snapshot: true });
    await SplitGroup.findOne({}, { _id: 1 }).session(session).lean();
    const pinned = session.snapshotTime;
    if (!pinned) throw new ReconcileUnavailable("snapshot_time_missing");
    await SplitLedgerEntry.findOne({}, { _id: 1 }).session(session).lean();
    if (!session.snapshotTime || !pinned.equals(session.snapshotTime)) throw new ReconcileUnavailable("snapshot_time_moved");
    return { ok: true };
  } catch (error) {
    const reason = classifyLoadError(error);
    console.error(`[split] RECONCILE_SNAPSHOT_UNAVAILABLE reason=${reason}: ${error.message}`);
    return { ok: false, reason };
  } finally {
    if (session) await session.endSession().catch(() => {});
  }
};

/**
 * Reconciles one group in a snapshot.
 * @param {object} [options]
 *   maxDurationMs  abort (fail closed) when the run takes longer
 *   shouldAbort    () → boolean, checked between reads; true (e.g. the
 *                  worker lost its lease, Step 4.5) → fail closed, reason "aborted"
 *   hooks          tests only: { afterGroupRead(), onEntry(entry) }
 * @returns {{ status: "clean"|"failed"|"skipped"|"unavailable", reason?, result?, groupId }}
 */
const reconcileGroup = async (groupId, { maxDurationMs = DEFAULT_MAX_DURATION_MS, shouldAbort = null, hooks = {} } = {}) => {
  const started = Date.now();
  const budget = Math.min(maxDurationMs, SNAPSHOT_WINDOW_MS);
  let session;
  try {
    const overBudget = () => {
      if (Date.now() - started > budget) throw new ReconcileUnavailable("time_budget_exceeded");
      if (shouldAbort && shouldAbort()) throw new ReconcileUnavailable("aborted");
    };
    session = await mongoose.startSession({ snapshot: true });
    const group = await SplitGroup.findById(groupId).session(session).lean();
    const pinned = session.snapshotTime;
    if (!pinned) throw new ReconcileUnavailable("snapshot_time_missing");
    if (!group || group.status === "deleted") return { status: "skipped", reason: group ? "deleted" : "not_found", groupId: String(groupId) };
    if (hooks.afterGroupRead) await hooks.afterGroupRead();
    overBudget();

    // one operation at a time on the snapshot session
    const expenses = await SplitExpense.find({ group: group._id }).sort({ _id: 1 }).session(session).lean();
    // checkpoints are read raw (exactly as stored, not cast by the model) with the reports they name
    const checkpoints = await readOptional("split_ledger_checkpoints", group._id, session);
    const reportIds = [...new Set(checkpoints.map((cp) => cp && cp.reportId).filter((id) => id && mongoose.isValidObjectId(id)).map(String))];
    const checkpointReports = reportIds.length > 0 ? await SplitReconciliationReport.find({ _id: { $in: reportIds.map(oid) } }).session(session).lean() : [];
    const recoveryActions = await readOptional("split_recovery_actions", group._id, session);
    // settlements are read raw (exactly as stored), like checkpoints (Phase 5, R10)
    const settlements = await readOptional("split_settlements", group._id, session);
    overBudget();
    let reconciler;
    try {
      reconciler = createReconciler({ group, expenses, checkpoints, checkpointReports, recoveryActions, settlements });
    } catch (error) {
      throw new ReconcileUnavailable("core_error", error);
    }
    const cursor = SplitLedgerEntry.find({ group: group._id }).sort({ sequence: 1, _id: 1 }).session(session).lean().cursor();
    try {
      for await (const entry of cursor) {
        overBudget();
        if (hooks.onEntry) await hooks.onEntry(entry);
        try {
          reconciler.addEntry(entry);
        } catch (error) {
          throw new ReconcileUnavailable("core_error", error);
        }
      }
    } finally {
      await cursor.close().catch(() => {});
    }
    if (!session.snapshotTime || !pinned.equals(session.snapshotTime)) throw new ReconcileUnavailable("snapshot_time_moved");
    overBudget();
    let result;
    try {
      result = reconciler.finish();
    } catch (error) {
      throw new ReconcileUnavailable("core_error", error);
    }
    return { status: result.clean ? "clean" : "failed", result, groupId: String(group._id) };
  } catch (error) {
    const reason = classifyLoadError(error);
    const cause = error instanceof ReconcileUnavailable && error.cause ? error.cause.message : error.message;
    console.error(`[split] RECONCILE_UNAVAILABLE group=${groupId} reason=${reason}: ${cause}`);
    return { status: "unavailable", reason, groupId: String(groupId) };
  } finally {
    if (session) await session.endSession().catch(() => {});
  }
};

/**
 * Every record the core examines for one group, read at ONE snapshot time
 * into memory (recovery planning, Step 4.6: the core is run again over the
 * planned changes). Same fail-closed rules as reconcileGroup.
 * @returns {{ status: "ok", data } | { status: "skipped"|"unavailable", reason }}
 *   data = { group, expenses, entries, checkpoints, checkpointReports, recoveryActions, settlements }
 */
const loadSnapshotData = async (groupId, { maxDurationMs = DEFAULT_MAX_DURATION_MS } = {}) => {
  const started = Date.now();
  const budget = Math.min(maxDurationMs, SNAPSHOT_WINDOW_MS);
  let session;
  try {
    session = await mongoose.startSession({ snapshot: true });
    const group = await SplitGroup.findById(groupId).session(session).lean();
    const pinned = session.snapshotTime;
    if (!pinned) throw new ReconcileUnavailable("snapshot_time_missing");
    if (!group || group.status === "deleted") return { status: "skipped", reason: group ? "deleted" : "not_found" };
    const expenses = await SplitExpense.find({ group: group._id }).sort({ _id: 1 }).session(session).lean();
    const checkpoints = await readOptional("split_ledger_checkpoints", group._id, session);
    const reportIds = [...new Set(checkpoints.map((cp) => cp && cp.reportId).filter((id) => id && mongoose.isValidObjectId(id)).map(String))];
    const checkpointReports = reportIds.length > 0 ? await SplitReconciliationReport.find({ _id: { $in: reportIds.map(oid) } }).session(session).lean() : [];
    const recoveryActions = await readOptional("split_recovery_actions", group._id, session);
    const settlements = await readOptional("split_settlements", group._id, session);
    const entries = await SplitLedgerEntry.find({ group: group._id }).sort({ sequence: 1, _id: 1 }).session(session).lean();
    if (!session.snapshotTime || !pinned.equals(session.snapshotTime)) throw new ReconcileUnavailable("snapshot_time_moved");
    if (Date.now() - started > budget) throw new ReconcileUnavailable("time_budget_exceeded");
    return { status: "ok", data: { group, expenses, entries, checkpoints, checkpointReports, recoveryActions, settlements } };
  } catch (error) {
    const reason = classifyLoadError(error);
    console.error(`[split] RECONCILE_UNAVAILABLE group=${groupId} reason=${reason}: ${error.message}`);
    return { status: "unavailable", reason };
  } finally {
    if (session) await session.endSession().catch(() => {});
  }
};

/** The result's canonical text and hash still match its body (nothing altered since the run). */
const resultIntact = (result) => {
  try {
    return (
      typeof result.reportText === "string" &&
      canonicalize(result.report) === result.reportText &&
      domainHash(CONTEXTS.reconciliationReport, result.reportText) === result.reportHash &&
      result.report.sequence === result.sequence &&
      result.report.result === (result.clean ? "clean" : "failed")
    );
  } catch {
    return false;
  }
};

/**
 * (c) + (d) of a clean recording when a checkpoint is due. Returns null when
 * none is due, else { created, sequence?, reason? }.
 */
const createCheckpointIfDue = async (session, groupId, result, { fenced, at }) => {
  const { sequence } = result;
  const latest = await SplitLedgerCheckpoint.findOne({ group: groupId }, { sequence: 1 }).sort({ sequence: -1 }).session(session).lean();
  const since = sequence - (latest ? latest.sequence : 0);
  if (sequence < 1 || since < checkpointRules.CHECKPOINT_INTERVAL) return null;
  if (!fenced) return { created: false, reason: "fence_required" };
  const group = await SplitGroup.findOne({ _id: groupId }, { financialLock: 1 }).session(session).lean();
  if (group.financialLock && group.financialLock.state === "locked") return { created: false, reason: "group_locked" };
  if (!result.clean || result.report.entryCount !== sequence) return { created: false, reason: "not_clean" };

  const [report] = await SplitReconciliationReport.create(
    [{ group: groupId, purpose: "checkpoint", sequence, writeSeq: result.writeSeq, reportHash: result.reportHash, report: result.reportText }],
    { session }
  );
  const balances = checkpointRules.rowsFromVector(result.report.vectors.L);
  const body = { group: groupId, sequence, entryCount: sequence, balances };
  await SplitLedgerCheckpoint.create(
    [{ ...body, balancesHash: checkpointRules.balancesHashOf(body), reportId: report._id, reportHash: result.reportHash }],
    { session }
  );
  const linked = await SplitGroup.updateOne({ _id: groupId, ledgerSeq: sequence }, { $set: { "lastReconciled.reportId": report._id, "lastReconciled.at": at } }, { session });
  if (linked.matchedCount !== 1) throw new NotRecorded("stale"); // aborts the report and checkpoint too
  return { created: true, sequence };
};

/** Same report body apart from writeSeq (which the lock itself changes). */
const sameFailure = (storedText, body) => {
  try {
    return canonicalize({ ...JSON.parse(storedText), writeSeq: 0 }) === canonicalize({ ...body, writeSeq: 0 });
  } catch {
    return false;
  }
};

class NotRecorded extends Error {
  constructor(outcome) {
    super(outcome);
    this.outcome = outcome;
  }
}

/**
 * Records a finished run (see the module comment).
 * @param run       the value returned by reconcileGroup (status clean/failed)
 * @param options
 *   fence(session) → boolean   first operation of the transaction (Step 4.5 lease)
 *   worker         { owner, fence } stored with a failure report, or null
 * @returns {{ recorded: boolean, outcome, incidentId?, publicRef?, reportId? }}
 *   outcome: "clean" | "locked" | "attached" | "duplicate" | "stale" | "fenced_out" | "busy" | "not_recordable"
 */
const recordResult = async (run, { fence = null, worker = null } = {}) => {
  if (!run || (run.status !== "clean" && run.status !== "failed")) return { recorded: false, outcome: "not_recordable" };
  const { result } = run;
  // only a complete result of this group, whose verdict matches its status
  if (
    !result ||
    result.report.group !== String(run.groupId) ||
    result.clean !== (run.status === "clean") ||
    !Number.isSafeInteger(result.sequence) ||
    result.sequence < 0 ||
    (run.status === "failed" && !result.lockReason) ||
    !resultIntact(result)
  ) {
    return { recorded: false, outcome: "not_recordable" };
  }
  const groupId = oid(run.groupId);
  const sequence = result.sequence;
  let outcome;
  try {
    await runFinanceTransaction({}, async (session) => {
      outcome = null;
      if (fence && !(await fence(session))) throw new NotRecorded("fenced_out");
      const at = new Date();
      const atSequence = { ledgerSeq: sequence, status: { $ne: "deleted" } };

      if (run.status === "clean") {
        // (b) the group, conditional on the snapshot's sequence
        const updated = await SplitGroup.updateOne(
          { _id: groupId, ...atSequence },
          {
            $set: {
              lastReconciled: { sequence, reportHash: result.reportHash, reportId: null, at },
              lastReconciledSeq: sequence,
              lastReconciledAt: at,
            },
          },
          { session }
        );
        if (updated.matchedCount !== 1) throw new NotRecorded("stale");
        const checkpoint = await createCheckpointIfDue(session, groupId, result, { fenced: Boolean(fence), at });
        outcome = { recorded: true, outcome: "clean", ...(checkpoint ? { checkpoint } : {}) };
        return {};
      }

      // failed. The group must still be at the snapshot's sequence.
      const current = await SplitGroup.findOne({ _id: groupId, ...atSequence }, { financialLock: 1 }).session(session).lean();
      if (!current) throw new NotRecorded("stale");
      const isLocked = current.financialLock && current.financialLock.state === "locked";
      const fields = { _id: 1, incidentId: 1, publicRef: 1, report: 1, reportHash: 1 };
      // the identical report (same hash) is already stored for this sequence
      const identical = await SplitReconciliationReport.findOne({ group: groupId, sequence, purpose: "failure", reportHash: result.reportHash }, fields).session(session).lean();
      // while the group is still locked: the latest failure at this sequence with the same body
      // apart from writeSeq (the lock itself bumps writeSeq) is the same incident
      let sameAsLatest = null;
      if (isLocked && !identical) {
        const latest = await SplitReconciliationReport.findOne({ group: groupId, sequence, purpose: "failure" }, fields)
          .sort({ createdAt: -1, _id: -1 })
          .session(session)
          .lean();
        if (latest && sameFailure(latest.report, result.report)) sameAsLatest = latest;
      }
      const existing = isLocked ? identical || sameAsLatest : null;
      if (existing) {
        outcome = { recorded: false, outcome: "duplicate", incidentId: existing.incidentId, publicRef: existing.publicRef, reportId: existing._id };
        return {};
      }

      const incidentId = lockService.newIncidentId(at);
      const reason = result.lockReason;
      let publicRef;
      let kind;
      const locked = await lockService.lockInSession(session, groupId, { reason, lockedBy: "system", incidentId }, { filter: { ledgerSeq: sequence } });
      if (locked.locked) {
        publicRef = locked.publicRef;
        kind = "locked";
      } else {
        const attached = await lockService.attachIncidentInSession(session, groupId, incidentId, { reason }, { filter: { ledgerSeq: sequence } });
        if (attached.result === "not_locked") throw new NotRecorded("stale"); // moved on, or deleted
        publicRef = attached.publicRef;
        kind = "attached";
      }
      // an unlocked group with an identical stored report (only possible if it was unlocked
      // without a write in between): lock again and point at the stored report
      let reportId = identical ? identical._id : null;
      if (!reportId) {
        const [report] = await SplitReconciliationReport.create(
          [
            {
              group: groupId,
              purpose: "failure",
              sequence,
              writeSeq: result.writeSeq,
              reportHash: result.reportHash,
              report: result.reportText,
              incidentId,
              publicRef: publicRef || undefined,
              worker: worker || null,
            },
          ],
          { session }
        );
        reportId = report._id;
      }
      outcome = { recorded: true, outcome: kind, incidentId, publicRef, reportId, lock: locked.locked ? locked : null, reason };
      return {};
    });
  } catch (error) {
    if (error instanceof NotRecorded) {
      console.error(`[split] RECONCILE_NOT_RECORDED group=${groupId} as_of=${sequence} outcome=${error.outcome}`);
      return { recorded: false, outcome: error.outcome };
    }
    if (error instanceof SplitError && error.code === "TRY_AGAIN") {
      // the group stayed busy past the transaction budget: nothing committed; a later run retries
      console.error(`[split] RECONCILE_NOT_RECORDED group=${groupId} as_of=${sequence} outcome=busy`);
      return { recorded: false, outcome: "busy" };
    }
    throw error;
  }

  if (outcome.outcome === "locked" || outcome.outcome === "attached") {
    const codes = [...new Set(result.findings.filter((f) => f.severity !== "warning").map((f) => f.code))].join(",");
    // operator log: internal incident and report ids; vectors stay in the stored report
    console.error(
      `[split] LEDGER_RECONCILIATION_FAILED group=${groupId} as_of=${sequence} reason=${outcome.reason} codes=${codes} incident=${outcome.incidentId} ref=${outcome.publicRef} report=${outcome.reportId} hash=${result.reportHash}`
    );
    if (outcome.lock) lockService.logLock(groupId, outcome.lock);
  }
  const { lock, reason, ...visible } = outcome;
  return visible;
};

module.exports = { reconcileGroup, loadSnapshotData, recordResult, probeSnapshot, resultIntact, SNAPSHOT_WINDOW_MS, DEFAULT_MAX_DURATION_MS };
