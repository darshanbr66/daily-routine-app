const mongoose = require("mongoose");

const SplitGroup = require("../../src/models/split/SplitGroup");
const SplitExpense = require("../../src/models/split/SplitExpense");
const SplitRecoveryAction = require("../../src/models/split/SplitRecoveryAction");
const SplitReconciliationReport = require("../../src/models/split/SplitReconciliationReport");
const User = require("../../src/models/User");
const ledger = require("../../src/services/split/ledger.service");
const lockService = require("../../src/services/split/lock.service");
const activity = require("../../src/services/split/activity.service");
const reconciliation = require("../../src/services/split/reconciliation.service");
const { runFinanceTransaction } = require("../../src/services/split/transaction");
const defaultTrust = require("./trust");
const { recoveryError, peekPayload, keyIdOf } = require("./crypto");
const { verifyRegistry, operatorAt, reviewerAt, assertTrust } = require("./registry");
const { verifySubmission, verifyApproval } = require("./approval");
const { buildPacket, packetHashOf, stateOf } = require("./packet");

/**
 * Executing an approved recovery packet (phase-4 plan §8.4 steps 4–7).
 *
 * PRODUCTION (SPLIT_ENV=production, or any non-local database): refused
 * unless every check holds —
 *   a registry signed by the PINNED custodian key; roles disjoint; no rollback
 *   b approval signed by the reviewer's registry key; canonical; v 1
 *   c decision approved; issuedAt ≤ db now + 5 min; db now < expiresAt
 *   d incident, group, database, environment, operator, registry version
 *     match the arguments, the registry and the live database
 *   e reviewer ≠ operator ≠ custodian (ids and keys)
 *   f the reviewer is not a member of the group (user ids, emails,
 *     placeholder emails; active, former and anonymized records)
 *   g the packet rebuilt from the live, locked database has the same hash;
 *     the live pre-state hash equals the step's expected one
 *   h the approval id and { incidentId, step } are unused
 * With the empty trust anchor (trust.js ships empty) production refuses
 * everything: production recovery is disabled until three independent
 * people hold the three roles.
 *
 * NON-PRODUCTION (SPLIT_ENV ≠ production AND every database host local):
 * no registry, submission or approval; records say environment
 * "non-production" and approval null; everything else is identical.
 *
 * Steps (each one transaction, keyed by the unique { incidentId, step }):
 *   apply   recovery gate on the exact predicted state ($inc writeSeq,
 *           ledgerSeq) → cache rebuild → ledger.append (with its integrity
 *           checks) → expense pointers → SplitRecoveryAction → activity
 *           `balances_corrected` (public reference only)
 *   (then)  reconcile in a snapshot: must be clean AND equal the packet's
 *           expectedPostReconciliationHash; stored as a `pre_unlock` report
 *           and as lastReconciled. Otherwise the group stays locked.
 *   unlock  recovery gate + the recorded pre-unlock reconciliation →
 *           unlock → SplitRecoveryAction → activity `group_unlocked`
 * A re-run after an interruption skips completed steps (verified against
 * the packet hash) and continues; a completed step can't run again.
 */
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

/** "production" unless SPLIT_ENV ≠ production AND every host of the URI is local. */
const recoveryMode = ({ splitEnv = process.env.SPLIT_ENV, uri = process.env.MONGO_URI } = {}) => {
  if (splitEnv === "production") return "production";
  const match = /^mongodb:\/\/(?:[^@/]*@)?([^/?]+)/.exec(String(uri || ""));
  if (!match) return "production"; // mongodb+srv or unparsable: never treated as local
  return match[1].split(",").every((host) => LOCAL_HOST.test(host)) ? "non-production" : "production";
};

const dbNowMs = async () => {
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!(hello.localTime instanceof Date)) throw recoveryError("NO_DB_CLOCK", "The database clock is unavailable.");
  return hello.localTime.getTime();
};

const requestOf = (packet) => ({
  incidentId: packet.incidentId,
  operations: packet.operations,
  operatorId: packet.operatorId,
  reason: packet.reason,
  environment: packet.environment,
  database: packet.database,
  registryVersion: packet.registryVersion === null ? undefined : packet.registryVersion,
  commit: packet.commit,
});

const incidentFilter = (incidentId) => ({ $or: [{ "financialLock.incidentId": incidentId }, { "financialLock.relatedIncidents.incidentId": incidentId }] });

/** f: the reviewer is not (and never was) a member of the group. */
const assertIndependent = async (group, reviewer) => {
  const userIds = new Set(reviewer.appAccounts.userIds);
  const emails = new Set(reviewer.appAccounts.emails);
  const byEmail = emails.size > 0 ? await User.find({ email: { $in: [...emails] } }, { _id: 1 }).lean() : [];
  for (const u of byEmail) userIds.add(String(u._id));
  for (const m of group.members) {
    if (m.user && userIds.has(String(m.user))) throw recoveryError("REVIEWER_IS_MEMBER", "The reviewer has an account that is (or was) a member of this group.");
    if (m.email && emails.has(String(m.email).trim().toLowerCase())) throw recoveryError("REVIEWER_IS_MEMBER", "The reviewer's email is a placeholder member of this group.");
  }
};

/** a–f for production; returns what the records store. */
const authorize = async ({ packet, packetHash, submission, approval, registry, operatorId, trust, group }) => {
  assertTrust(trust);
  const highest = await SplitRecoveryAction.findOne({ environment: "production", registryVersion: { $ne: null } }, { registryVersion: 1 }).sort({ registryVersion: -1 }).lean();
  const verified = verifyRegistry(registry, { trust, minVersion: highest ? highest.registryVersion : 0 });
  const reg = verified.registry;
  if (packet.registryVersion !== reg.registryVersion) throw recoveryError("APPROVAL_MISMATCH", "The packet was made for another registry version.");
  const now = await dbNowMs();
  const operator = operatorAt(reg, operatorId, now);
  verifySubmission(submission, { operatorPublicKey: operator.publicKey, packet, packetHash });
  const reviewerId = peekPayload(approval).reviewerId;
  const reviewer = reviewerAt(reg, reviewerId, now);
  const payload = verifyApproval(approval, {
    reviewerPublicKey: reviewer.publicKey,
    packet,
    packetHash,
    dbNowMs: now,
    database: mongoose.connection.db.databaseName,
    environment: "production",
    operatorId,
    registryVersion: reg.registryVersion,
  });
  // e: separation of roles (also guaranteed by the registry's disjointness)
  const keys = [keyIdOf(operator.publicKey), keyIdOf(reviewer.publicKey), trust.custodianKeyId];
  if (new Set(keys).size !== 3 || reviewerId === operatorId || reviewerId === reg.custodian.id || operatorId === reg.custodian.id) {
    throw recoveryError("ROLES_NOT_DISJOINT", "Operator, reviewer and custodian must be different people and keys.");
  }
  await assertIndependent(group, reviewer); // f
  return { registryVersion: reg.registryVersion, registryHash: verified.registryHash, registry, submission, approval: { approvalId: payload.approvalId, envelope: approval } };
};

/** Clean post-recovery reconciliation equal to the prediction → pre_unlock report + lastReconciled. */
const recordPreUnlock = async (packet, recoveryActionId) => {
  const groupId = oid(packet.groupId);
  const run = await reconciliation.reconcileGroup(groupId);
  if (run.status !== "clean" || run.result.reportHash !== packet.expectedPostReconciliationHash || !reconciliation.resultIntact(run.result)) {
    throw recoveryError(
      "POST_RECONCILIATION_MISMATCH",
      `After the correction the reconciliation is ${run.status}${run.result ? ` (hash ${run.result.reportHash})` : ""}, not the approved outcome. The group stays locked; a new packet is needed.`
    );
  }
  const { result } = run;
  let reportId = null;
  await runFinanceTransaction({}, async (session) => {
    const group = await SplitGroup.findOne(
      { _id: groupId, "financialLock.state": "locked", ...incidentFilter(packet.incidentId), ledgerSeq: result.sequence, writeSeq: result.writeSeq },
      { _id: 1 },
      { session }
    ).lean();
    if (!group) throw recoveryError("STATE_CHANGED", "The group changed after the reconciliation; run execute again.");
    const existing = await SplitReconciliationReport.findOne({ group: groupId, sequence: result.sequence, purpose: "pre_unlock", reportHash: result.reportHash }, { _id: 1 }, { session }).lean();
    if (existing) reportId = existing._id;
    else {
      const [report] = await SplitReconciliationReport.create(
        [{ group: groupId, purpose: "pre_unlock", sequence: result.sequence, writeSeq: result.writeSeq, reportHash: result.reportHash, report: result.reportText, incidentId: packet.incidentId, recoveryActionId: recoveryActionId ? oid(recoveryActionId) : null }],
        { session }
      );
      reportId = report._id;
    }
    const at = new Date();
    const updated = await SplitGroup.updateOne(
      { _id: groupId, ledgerSeq: result.sequence, writeSeq: result.writeSeq },
      { $set: { lastReconciled: { sequence: result.sequence, reportHash: result.reportHash, reportId, at }, lastReconciledSeq: result.sequence, lastReconciledAt: at } },
      { session }
    );
    if (updated.matchedCount !== 1) throw recoveryError("STATE_CHANGED", "The group changed after the reconciliation; run execute again.");
    return {};
  });
  return { reportId, reportHash: result.reportHash };
};

const recordBase = (packet, packetHash, step, auth, operatorId) => ({
  incidentId: packet.incidentId,
  step: step.step,
  action: step.action,
  group: oid(packet.groupId),
  operator: { type: "operator", id: operatorId },
  environment: packet.environment,
  registryVersion: auth ? auth.registryVersion : null,
  registryHash: auth ? auth.registryHash : null,
  registry: auth ? auth.registry : null,
  packetHash,
  submission: auth ? auth.submission : null,
  approval: auth ? auth.approval : null,
  preStateHash: step.preState.hash,
  before: packet.vectors.before,
  after: packet.vectors.after,
  expectedPostReconciliationHash: packet.expectedPostReconciliationHash,
  reason: packet.reason,
  commit: packet.commit,
});

const applyStep = async (packet, packetHash, step, auth, operatorId) => {
  const groupId = oid(packet.groupId);
  const entries = step.entries.map((e) => ({
    _id: e.id,
    kind: e.kind,
    source: { type: e.source.type, id: oid(e.source.id), version: e.source.version },
    reverses: e.reverses ? oid(e.reverses) : null,
    postings: e.postings.map((p) => ({ memberId: p.member, deltaMinor: p.deltaMinor })),
    edges: e.edges.map((x) => ({ from: x.from, to: x.to, amountMinor: x.amountMinor })),
  }));
  await runFinanceTransaction({}, async (session) => {
    // recovery gate: the exact state the approved packet was built from
    const gated = await SplitGroup.findOneAndUpdate(
      { _id: groupId, status: { $ne: "deleted" }, "financialLock.state": "locked", ...incidentFilter(packet.incidentId), writeSeq: step.preState.writeSeq, ledgerSeq: step.preState.ledgerSeq },
      { $inc: { writeSeq: 1, ledgerSeq: entries.length } },
      { session, returnDocument: "after" }
    );
    if (!gated) throw recoveryError("STATE_CHANGED", "The group is no longer in the state the packet was approved for.");
    if (step.cacheRebuild) {
      const set = {};
      const arrayFilters = [];
      step.cacheRebuild.forEach((row, i) => {
        set[`members.$[m${i}].balanceMinor`] = row.balanceMinor;
        arrayFilters.push({ [`m${i}._id`]: oid(row.member) });
      });
      await SplitGroup.updateOne({ _id: groupId }, { $set: set }, { session, arrayFilters });
    }
    let docs = [];
    if (entries.length > 0) {
      const fresh = await SplitGroup.findById(groupId, null, { session }).lean();
      docs = await ledger.append(session, fresh, entries, null); // same integrity checks as every write
      docs.forEach((doc, i) => {
        if (doc.sequence !== step.entries[i].sequence) throw recoveryError("STATE_CHANGED", "Sequence numbers differ from the packet.");
      });
    }
    for (const u of step.expenseUpdates) {
      const r = await SplitExpense.updateOne({ _id: oid(u.expenseId), group: groupId, version: u.version, status: "active" }, { $set: { currentLedgerEntry: oid(u.currentLedgerEntry) } }, { session });
      if (r.matchedCount !== 1) throw recoveryError("STATE_CHANGED", "An expense changed since the packet was built.");
    }
    await SplitRecoveryAction.create([{ _id: oid(step.actionId), ...recordBase(packet, packetHash, step, auth, operatorId), ledgerEntryIds: docs.map((d) => d._id) }], { session });
    const after = await SplitGroup.findById(groupId, { financialLock: 1, ledgerSeq: 1 }, { session }).lean();
    await activity.record(session, {
      group: groupId,
      actorUser: null,
      actorMember: null,
      action: "balances_corrected",
      target: { type: "group", id: groupId },
      summary: { publicRef: after.financialLock.publicRef || null },
      involvedMembers: [],
      sequenceAfter: after.ledgerSeq,
    });
    return {};
  });
};

const unlockStep = async (packet, packetHash, step, auth, operatorId, preUnlock) => {
  const groupId = oid(packet.groupId);
  let publicRef = null;
  await runFinanceTransaction({}, async (session) => {
    const outcome = await lockService.unlockForRecoveryInSession(session, groupId, {
      incidentId: packet.incidentId,
      writeSeq: step.preState.writeSeq,
      ledgerSeq: step.preState.ledgerSeq,
      reportHash: packet.expectedPostReconciliationHash,
    });
    if (!outcome.unlocked) throw recoveryError("STATE_CHANGED", "The group is not in the state the packet predicted for unlocking.");
    publicRef = outcome.publicRef;
    await SplitRecoveryAction.create(
      [{ ...recordBase(packet, packetHash, step, auth, operatorId), reportIds: [preUnlock.reportId], reportHashes: [preUnlock.reportHash] }],
      { session }
    );
    return {};
  });
  console.log(`[split] GROUP_UNLOCKED group=${groupId} incident=${packet.incidentId} ref=${publicRef}`);
};

/**
 * @param options
 *   packet, submission, approval, registry   parsed files (production: all required)
 *   confirmDb     must equal the connected database's name
 *   operatorId    the operator running it (must match the packet)
 *   mode          recoveryMode() — tests may force "production"
 *   trust         defaults to trust.js (empty → production refuses)
 *   stopAfter     tests only: "apply" | "pre_unlock" (simulate an interruption)
 * @returns {{ completed: [steps], unlocked: boolean }}
 */
const executeRecovery = async ({ packet, submission = null, approval = null, registry = null, confirmDb, operatorId, mode = recoveryMode(), trust = defaultTrust, stopAfter = null }) => {
  const database = mongoose.connection.db.databaseName;
  if (confirmDb !== database) throw recoveryError("CONFIRM_DB", `--confirm-db must name the connected database (${database}).`);
  if (mode === "production") assertTrust(trust); // empty pin → nothing else happens
  const packetHash = packetHashOf(packet);
  if (packet.environment !== mode) throw recoveryError("APPROVAL_MISMATCH", `The packet is for ${packet.environment}, this is ${mode}.`);
  if (packet.database !== database) throw recoveryError("APPROVAL_MISMATCH", "The packet is for another database.");
  if (packet.operatorId !== operatorId) throw recoveryError("APPROVAL_MISMATCH", "The packet was made by another operator.");

  const done = await SplitRecoveryAction.find({ incidentId: packet.incidentId }).sort({ step: 1 }).lean();
  for (const record of done) {
    if (record.packetHash !== packetHash) throw recoveryError("INCIDENT_USED", "This incident already has steps from another packet. Open a new incident for a new packet.");
  }
  const group = await SplitGroup.findById(oid(packet.groupId)).lean();
  if (!group) throw recoveryError("NOT_FOUND", "Group not found.");

  let auth = null;
  if (mode === "production") {
    auth = await authorize({ packet, packetHash, submission, approval, registry, operatorId, trust, group });
    // h: the approval id is unused for the steps still to run
    const pending = packet.steps.filter((s) => !done.some((d) => d.step === s.step)).map((s) => s.step);
    if (await SplitRecoveryAction.exists({ "approval.approvalId": auth.approval.approvalId, step: { $in: pending } })) throw recoveryError("APPROVAL_USED", "This approval was already used.");
  }

  const completed = [];
  let preUnlock = null;
  for (const step of packet.steps) {
    if (done.some((d) => d.step === step.step)) continue;
    if (step.action === "apply") {
      // g: rebuilt from the live, locked database → the same packet (covers the pre-state)
      const rebuilt = await reconciliation.loadSnapshotData(packet.groupId);
      if (rebuilt.status !== "ok") throw recoveryError("SNAPSHOT_UNAVAILABLE", `Can't read the group consistently (${rebuilt.reason}).`);
      if (buildPacket(rebuilt.data, requestOf(packet)).packetHash !== packetHash) throw recoveryError("PACKET_MISMATCH", "The live database no longer matches the approved packet.");
      await applyStep(packet, packetHash, step, auth, operatorId);
      completed.push(step.step);
      if (stopAfter === "apply") return { completed, unlocked: false };
    } else {
      // g: the live pre-state is the one the packet predicted
      const live = await reconciliation.loadSnapshotData(packet.groupId);
      if (live.status !== "ok") throw recoveryError("SNAPSHOT_UNAVAILABLE", `Can't read the group consistently (${live.reason}).`);
      if (stateOf(live.data).hash !== step.preState.hash) throw recoveryError("PACKET_MISMATCH", "The live state is not the one the packet predicted for unlocking.");
      if (packet.steps.length === 1 && buildPacket(live.data, requestOf(packet)).packetHash !== packetHash) throw recoveryError("PACKET_MISMATCH", "The live database no longer matches the approved packet.");
      const applyId = packet.steps[0].action === "apply" ? packet.steps[0].actionId : null;
      preUnlock = await recordPreUnlock(packet, applyId);
      if (stopAfter === "pre_unlock") return { completed, unlocked: false };
      await unlockStep(packet, packetHash, step, auth, operatorId, preUnlock);
      completed.push(step.step);
    }
  }
  const final = await SplitGroup.findById(oid(packet.groupId), { financialLock: 1 }).lean();
  return { completed, unlocked: final.financialLock.state === "unlocked" };
};

/**
 * `verify --incident`: re-checks every stored record of an incident later —
 * hashes, links to ledger entries and reports, and (production) every
 * signature against the pinned key. @returns { ok, problems[] }
 */
const verifyIncident = async (incidentId, { trust = defaultTrust } = {}) => {
  const problems = [];
  const records = await SplitRecoveryAction.find({ incidentId }).sort({ step: 1 }).lean();
  if (records.length === 0) problems.push("no recovery records for this incident");
  for (const r of records) {
    const label = `step ${r.step} (${r.action})`;
    if (records.some((x) => x.packetHash !== r.packetHash)) problems.push(`${label}: steps of one incident name different packets`);
    if (r.environment === "production") {
      try {
        const { registry } = verifyRegistry(r.registry, { trust });
        if (registry.registryVersion !== r.registryVersion) problems.push(`${label}: registry version differs`);
        const operator = registry.operators.find((o) => o.operatorId === r.operator.id);
        if (!operator) throw new Error("operator not in the registry");
        const sub = require("./crypto").verifyEnvelope(r.submission, { context: require("../../src/services/split/canonical").CONTEXTS.recoveryPacketSubmission, publicKey: operator.publicKey });
        if (sub.packetHash !== r.packetHash) problems.push(`${label}: submission names another packet`);
        const payload = peekPayload(r.approval.envelope);
        const reviewer = registry.reviewers.find((x) => x.reviewerId === payload.reviewerId);
        if (!reviewer) throw new Error("reviewer not in the registry");
        const approved = require("./crypto").verifyEnvelope(r.approval.envelope, { context: require("../../src/services/split/canonical").CONTEXTS.recoveryApproval, publicKey: reviewer.publicKey });
        if (approved.packetHash !== r.packetHash || approved.approvalId !== r.approval.approvalId) problems.push(`${label}: approval names another packet or id`);
      } catch (error) {
        problems.push(`${label}: ${error.message}`);
      }
    } else if (r.approval !== null || r.submission !== null) {
      problems.push(`${label}: a non-production record carries approvals`);
    }
    if (r.action === "apply") {
      const entries = await mongoose.connection.collection("split_ledger_entries").find({ _id: { $in: r.ledgerEntryIds } }).toArray();
      if (entries.length !== r.ledgerEntryIds.length) problems.push(`${label}: listed ledger entries are missing`);
      for (const e of entries) {
        if (e.kind === "correction" && String(e.source.id) !== String(r._id)) problems.push(`${label}: correction ${e._id} names another action`);
      }
    } else {
      const reports = await SplitReconciliationReport.find({ _id: { $in: r.reportIds } }).lean();
      if (reports.length !== 1 || reports[0].purpose !== "pre_unlock" || reports[0].reportHash !== r.expectedPostReconciliationHash) problems.push(`${label}: the pre-unlock report is missing or differs from the approved outcome`);
    }
  }
  return { ok: problems.length === 0, problems };
};

/** `lock`: an operator lock with a new incident, or a new incident attached to the existing lock. */
const lockByOperator = async ({ groupId, operatorId }) => {
  const outcome = await lockService.lock(oid(groupId), { reason: "operator", lockedBy: "operator", operatorId });
  if (outcome.locked) return { action: "locked", incidentId: outcome.incidentId, publicRef: outcome.publicRef };
  const incidentId = lockService.newIncidentId();
  const result = await lockService.attachIncident(oid(groupId), incidentId, { reason: "operator" });
  if (result === "not_locked") throw recoveryError("NOT_FOUND", "Group not found.");
  const fresh = await SplitGroup.findById(oid(groupId), { financialLock: 1 }).lean();
  return { action: result === "full" ? "full" : "attached", incidentId: result === "full" ? null : incidentId, publicRef: fresh.financialLock.publicRef };
};

module.exports = { executeRecovery, verifyIncident, lockByOperator, recoveryMode, dbNowMs, assertIndependent };
