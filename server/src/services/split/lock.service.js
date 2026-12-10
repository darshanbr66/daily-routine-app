const crypto = require("node:crypto");

const SplitGroup = require("../../models/split/SplitGroup");
const { runFinanceTransaction } = require("./transaction");
const activity = require("./activity.service");
const { LOCKED_MESSAGE } = require("./groupGate");

/**
 * Group-level financial lock (financial rules §11.7, FL-1–FL-9;
 * phase-4 plan §6.3).
 *
 * There is deliberately NO API endpoint to lock or unlock a group. Locks
 * are set automatically by the system (write-path invariant failures,
 * read-path verification failures, reconciliation) or by an operator's
 * recovery script. Unlocking is only possible through the reviewed
 * recovery procedure after a clean reconciliation (FL-5, Step 4.6).
 *
 * Every lock carries:
 *   incidentId — internal, "INC-YYYYMMDD-<8 hex>"; operators and logs only
 *   publicRef  — public, "R-XXXX-XXXX" (40 random bits, Crockford base32);
 *                the only identifier members ever see (S5)
 * Activity records carry only publicRef.
 *
 * While locked the group gate refuses financial writes with
 * 423 GROUP_LOCKED, and every response hides all amounts (R7, S6).
 */
const REASONS = Object.freeze(["cache_drift", "reconciliation_failed", "ledger_invariant", "operator"]);
const SYSTEM_REASONS = Object.freeze(["cache_drift", "reconciliation_failed", "ledger_invariant"]);
const MAX_RELATED_INCIDENTS = 20;

const INCIDENT_ID_PATTERN = /^INC-[0-9]{8}-[0-9a-f]{8}$/;
const PUBLIC_REF_PATTERN = /^R-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
const OPERATOR_ID_PATTERN = /^op:[a-z0-9][a-z0-9_-]{0,62}$/;

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** "INC-20261208-1a2b3c4d" (UTC date + 32 random bits). */
const newIncidentId = (now = new Date()) => {
  const day = now.toISOString().slice(0, 10).replace(/-/g, "");
  return `INC-${day}-${crypto.randomBytes(4).toString("hex")}`;
};

/** "R-7KQ2-M9XD": 40 random bits as 8 Crockford base32 characters. */
const newPublicRef = () => {
  const bytes = crypto.randomBytes(5);
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let text = "";
  for (let i = 7; i >= 0; i -= 1) text += CROCKFORD[Number((bits >> BigInt(i * 5)) & 31n)];
  return `R-${text.slice(0, 4)}-${text.slice(4)}`;
};

const lockError = (message) => new Error(`lock.service: ${message}`);

const readLockOptions = ({ reason, lockedBy = "system", operatorId = null, incidentId = null } = {}) => {
  if (!REASONS.includes(reason)) throw lockError(`unknown lock reason "${reason}".`);
  if (lockedBy === "system") {
    if (!SYSTEM_REASONS.includes(reason)) throw lockError("a system lock needs a system reason.");
    if (operatorId !== null) throw lockError("a system lock has no operator.");
  } else if (lockedBy === "operator") {
    // operators have their own identity type (P9) and never act as an app user
    if (typeof operatorId !== "string" || !OPERATOR_ID_PATTERN.test(operatorId)) throw lockError("an operator lock needs an operator id (op:<id>).");
  } else {
    throw lockError('lockedBy must be "system" or "operator".');
  }
  if (incidentId !== null && (typeof incidentId !== "string" || !INCIDENT_ID_PATTERN.test(incidentId))) {
    throw lockError("incidentId must look like INC-YYYYMMDD-<8 hex>.");
  }
  return { reason, lockedBy, operatorId, incidentId };
};

/**
 * Locks an unlocked group. Returns { locked: true, incidentId, publicRef }
 * when this call locked it, { locked: false } when it was already locked
 * (or does not exist). Never changes an existing lock.
 */
/**
 * The lock itself, inside the caller's transaction. `filter` adds
 * conditions to the group match (reconciliation: the exact ledgerSeq of
 * its snapshot). Returns { locked: true, incidentId, publicRef, lockedAt,
 * group } or { locked: false } — never logs (callers log after commit).
 */
const lockInSession = async (session, groupId, options, { filter = {} } = {}) => {
  const { reason, lockedBy, operatorId, incidentId: given } = readLockOptions(options);
  const incidentId = given || newIncidentId();
  const publicRef = newPublicRef();
  const lockedAt = new Date();
  const group = await SplitGroup.findOneAndUpdate(
    { ...filter, _id: groupId, status: { $ne: "deleted" }, "financialLock.state": "unlocked" },
    {
      $set: {
        "financialLock.state": "locked",
        "financialLock.reason": reason,
        "financialLock.incidentId": incidentId,
        "financialLock.publicRef": publicRef,
        "financialLock.lockedAt": lockedAt,
        "financialLock.lockedBy": lockedBy,
        "financialLock.lockedByOperatorId": operatorId,
        "financialLock.relatedIncidents": [],
      },
      $inc: { writeSeq: 1 },
    },
    { session, returnDocument: "after" }
  );
  if (!group) return { locked: false };
  await activity.record(session, {
    group: group._id,
    actorUser: null,
    actorMember: null,
    action: "group_locked",
    target: { type: "group", id: group._id },
    summary: { publicRef },
    involvedMembers: [],
    sequenceAfter: group.ledgerSeq,
  });
  return { locked: true, incidentId, publicRef, lockedAt, reason, lockedBy, group };
};

const logLock = (groupId, outcome) => {
  // operator log only: maps the public reference to the internal incident
  console.error(`[split] GROUP_LOCKED group=${groupId} reason=${outcome.reason} by=${outcome.lockedBy} incident=${outcome.incidentId} ref=${outcome.publicRef}`);
};

const lock = async (groupId, options) => {
  readLockOptions(options); // refuse bad options before opening a transaction
  let outcome = { locked: false };
  await runFinanceTransaction({}, async (session) => {
    outcome = await lockInSession(session, groupId, options);
    return {};
  });
  if (!outcome.locked) return { locked: false };
  logLock(groupId, outcome);
  return { locked: true, incidentId: outcome.incidentId, publicRef: outcome.publicRef, lockedAt: outcome.lockedAt };
};

/** Phase 2/3 interface: true when this call locked the group. */
const lockGroup = async (groupId, options) => (await lock(groupId, options)).locked;

/**
 * Attaches an incident to an already locked group (P7). Sets
 * financialLock.incidentId only when it is null (locks stored before
 * Phase 4), otherwise appends to relatedIncidents (at most 20; further
 * ones are only logged). Never changes reason, lockedAt, lockedBy or an
 * existing publicRef; a lock stored before Phase 4 without a publicRef
 * gets one, so members can quote it.
 *
 * @returns "set" | "appended" | "duplicate" | "full" | "not_locked"
 */
const attachIncident = async (groupId, incidentId, { reason } = {}) => {
  readAttachOptions(incidentId, reason);
  let outcome = { result: "not_locked" };
  await runFinanceTransaction({}, async (session) => {
    outcome = await attachIncidentInSession(session, groupId, incidentId, { reason });
    return {};
  });
  console.error(`[split] LOCK_INCIDENT group=${groupId} incident=${incidentId} reason=${reason} result=${outcome.result}`);
  return outcome.result;
};

const readAttachOptions = (incidentId, reason) => {
  if (typeof incidentId !== "string" || !INCIDENT_ID_PATTERN.test(incidentId)) throw lockError("incidentId must look like INC-YYYYMMDD-<8 hex>.");
  if (!REASONS.includes(reason)) throw lockError(`unknown incident reason "${reason}".`);
};

/**
 * attachIncident inside the caller's transaction; `filter` adds group
 * conditions (reconciliation: its snapshot's ledgerSeq). Returns
 * { result, publicRef }; never logs.
 */
const attachIncidentInSession = async (session, groupId, incidentId, { reason } = {}, { filter = {} } = {}) => {
  readAttachOptions(incidentId, reason);
  const group = await SplitGroup.findOneAndUpdate(
    { ...filter, _id: groupId, status: { $ne: "deleted" }, "financialLock.state": "locked" },
    { $inc: { writeSeq: 1 } }, // serializes concurrent attaches and locks on this group
    { session, returnDocument: "after" }
  );
  if (!group) return { result: "not_locked", publicRef: null };
  const current = group.financialLock;
  const related = current.relatedIncidents || [];
  if (current.incidentId === incidentId || related.some((r) => r.incidentId === incidentId)) {
    return { result: "duplicate", publicRef: current.publicRef || null };
  }
  const set = {};
  let result;
  if (!current.incidentId) {
    set["financialLock.incidentId"] = incidentId;
    result = "set";
  } else if (related.length < MAX_RELATED_INCIDENTS) {
    result = "appended";
  } else {
    return { result: "full", publicRef: current.publicRef || null };
  }
  const publicRef = current.publicRef || newPublicRef();
  if (!current.publicRef) set["financialLock.publicRef"] = publicRef;
  const update = {};
  if (Object.keys(set).length > 0) update.$set = set;
  if (result === "appended") update.$push = { "financialLock.relatedIncidents": { incidentId, reason, at: new Date() } };
  await SplitGroup.updateOne({ _id: group._id }, update, { session });
  await activity.record(session, {
    group: group._id,
    actorUser: null,
    actorMember: null,
    action: "lock_incident_attached",
    target: { type: "group", id: group._id },
    summary: { publicRef },
    involvedMembers: [],
    sequenceAfter: group.ledgerSeq,
  });
  return { result, publicRef };
};

/**
 * System trigger (§7): locks the group with a new incident, or attaches
 * the new incident when it is already locked. Never throws: a failure to
 * record the lock is logged and the caller still refuses to show amounts.
 */
const lockForFailure = async (groupId, reason) => {
  const incidentId = newIncidentId();
  try {
    const outcome = await lock(groupId, { reason, lockedBy: "system", incidentId });
    if (!outcome.locked) await attachIncident(groupId, incidentId, { reason });
  } catch (error) {
    console.error(`[split] could not lock group=${groupId} after ${reason} (incident ${incidentId}):`, error.message);
  }
  const fresh = await SplitGroup.findById(groupId, { financialLock: 1 })
    .lean()
    .catch(() => null);
  return fresh && fresh.financialLock ? fresh.financialLock : null;
};

/**
 * Unlock — ONLY for the recovery tooling (scripts/split-recovery, plan
 * §8.4 step 7; Step 4.6). There is no route and no other caller. Inside the
 * recovery transaction, conditional on the exact locked state the approved
 * packet predicted: the open incident, writeSeq, ledgerSeq, and a recorded
 * clean pre-unlock reconciliation at that sequence with the expected hash.
 * Writes activity `group_unlocked` with the public reference only.
 * @returns { unlocked: true, publicRef, group } | { unlocked: false }
 */
const unlockForRecoveryInSession = async (session, groupId, { incidentId, writeSeq, ledgerSeq, reportHash }) => {
  if (typeof incidentId !== "string" || !INCIDENT_ID_PATTERN.test(incidentId)) throw lockError("incidentId must look like INC-YYYYMMDD-<8 hex>.");
  const before = await SplitGroup.findOne(
    {
      _id: groupId,
      status: { $ne: "deleted" },
      "financialLock.state": "locked",
      $or: [{ "financialLock.incidentId": incidentId }, { "financialLock.relatedIncidents.incidentId": incidentId }],
      writeSeq,
      ledgerSeq,
      "lastReconciled.sequence": ledgerSeq,
      "lastReconciled.reportHash": reportHash,
    },
    { financialLock: 1 },
    { session }
  ).lean();
  if (!before) return { unlocked: false };
  const group = await SplitGroup.findOneAndUpdate(
    { _id: groupId, writeSeq, "financialLock.state": "locked" },
    {
      $set: {
        "financialLock.state": "unlocked",
        "financialLock.reason": null,
        "financialLock.incidentId": null,
        "financialLock.publicRef": null,
        "financialLock.lockedAt": null,
        "financialLock.lockedBy": null,
        "financialLock.lockedByOperatorId": null,
        "financialLock.relatedIncidents": [],
      },
      $inc: { writeSeq: 1 },
    },
    { session, returnDocument: "after" }
  );
  if (!group) return { unlocked: false };
  const publicRef = before.financialLock.publicRef || null;
  await activity.record(session, {
    group: group._id,
    actorUser: null,
    actorMember: null,
    action: "group_unlocked",
    target: { type: "group", id: group._id },
    summary: { publicRef },
    involvedMembers: [],
    sequenceAfter: group.ledgerSeq,
  });
  return { unlocked: true, publicRef, group };
};

const isLocked = (group) => Boolean(group && group.financialLock && group.financialLock.state === "locked");

/**
 * The lock as members see it (R6, S5): a message, the public reference
 * and the date only. Never the internal incident id, the reason, who
 * locked it or any recovery detail.
 */
const publicLockView = (financialLock) => {
  if (!financialLock || financialLock.state !== "locked") return { locked: false };
  return {
    locked: true,
    message: LOCKED_MESSAGE,
    reference: financialLock.publicRef || null,
    since: financialLock.lockedAt ? new Date(financialLock.lockedAt).toISOString().slice(0, 10) : null,
  };
};

/** Fresh lock state of one group (re-read just before amounts are returned). */
const readLock = async (groupId) => {
  const group = await SplitGroup.findById(groupId, { financialLock: 1, status: 1 }).lean();
  return group ? group.financialLock || null : null;
};

module.exports = {
  unlockForRecoveryInSession,
  lockGroup,
  lock,
  lockInSession,
  logLock,
  attachIncident,
  attachIncidentInSession,
  lockForFailure,
  publicLockView,
  isLocked,
  readLock,
  newIncidentId,
  newPublicRef,
  REASONS,
  INCIDENT_ID_PATTERN,
  PUBLIC_REF_PATTERN,
  OPERATOR_ID_PATTERN,
  MAX_RELATED_INCIDENTS,
};
