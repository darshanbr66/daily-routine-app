const crypto = require("node:crypto");
const mongoose = require("mongoose");

const engine = require("../../src/services/split/engine");
const ledger = require("../../src/services/split/ledger.service");
const reconciliation = require("../../src/services/split/reconciliation.service");
const { reconcileModel } = require("../../src/services/split/reconciliationCore");
const { canonicalize, domainHash, hashValue, CONTEXTS } = require("../../src/services/split/canonical");
const { recoveryError, exactKeys } = require("./crypto");

/**
 * Recovery packets (phase-4 plan §8.4 step 2; financial rules §11.8).
 *
 * `buildPacket(data, request)` is PURE: given the records of one locked
 * group (read at one snapshot time) and the operator's request, it returns
 * the packet and its hash. `execute` rebuilds the packet from the live,
 * locked database and requires the same hash, so the approval binds the
 * exact correction AND the exact state it applies to.
 *
 * A packet has either two steps — 1 `apply` (all corrections and/or the
 * cache rebuild, in ONE transaction), 2 `unlock` — or only 1 `unlock`
 * when the current reconciliation is already clean.
 *
 * Operations (applied in this order inside step 1):
 *   rebuild-cache                       cached balances := ledger balances (all members)
 *   post-correction { postings[] }      a balanced `correction` entry
 *   reverse-duplicate { entryId }       reverses an extra un-reversed expense entry
 *   repost-missing { expenseId }        posts the missing entry of an active expense
 *                                       from its stored input; points currentLedgerEntry at it
 *
 * New records get DETERMINISTIC ids (SHA-256 over the incident and a name,
 * context recovery-id/v1), so the post-recovery reconciliation can be
 * computed in advance: `expectedPostReconciliationHash` is the pure core
 * run over the current records plus exactly the planned changes. It must
 * be clean, otherwise no packet is produced.
 *
 * Packets hold member ids, amounts and hashes only — no names or emails.
 */
const INCIDENT_ID = /^INC-[0-9]{8}-[0-9a-f]{8}$/;
const OPERATOR_ID = /^op:[a-z0-9][a-z0-9_-]{0,62}$/;
const OBJECT_ID = /^[a-f0-9]{24}$/;
const ENVIRONMENTS = ["production", "non-production"];

const str = (v) => (v === null || v === undefined ? null : String(v));
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const out = (n) => {
  if (n < BigInt(Number.MIN_SAFE_INTEGER) || n > BigInt(Number.MAX_SAFE_INTEGER)) throw recoveryError("UNSAFE_AMOUNT", "an amount is outside the safe integer range.");
  return Number(n);
};

/** Deterministic ObjectId for a recovery record (`name` unique within the incident). */
const recoveryObjectId = (incidentId, name) => {
  const hex = crypto
    .createHash("sha256")
    .update(Buffer.from(CONTEXTS.recoveryId, "utf8"))
    .update(Buffer.from([0]))
    .update(Buffer.from(canonicalize({ incidentId, name }), "utf8"))
    .digest("hex");
  return hex.slice(0, 24);
};

/** Ledger balances (BigInt) from stored entries. */
const ledgerBalances = (entries) => {
  const L = new Map();
  for (const e of entries) for (const p of e.postings || []) L.set(str(p.member), (L.get(str(p.member)) || 0n) + BigInt(p.deltaMinor));
  return L;
};

/** The state a step's pre-state hash covers (context recovery-state/v1). */
const stateOf = ({ group, entries }) => {
  const L = ledgerBalances(entries);
  const ids = [...new Set([...group.members.map((m) => str(m._id)), ...L.keys()])].sort();
  const K = new Map(group.members.map((m) => [str(m._id), BigInt(m.balanceMinor || 0)]));
  const lock = group.financialLock || {};
  const body = {
    v: 1,
    ledgerSeq: group.ledgerSeq,
    writeSeq: group.writeSeq,
    entryCount: entries.length,
    L: ids.map((member) => ({ member, minor: out(L.get(member) || 0n) })),
    K: ids.map((member) => ({ member, minor: out(K.get(member) || 0n) })),
    lock: { state: lock.state || "unlocked", incidentId: lock.incidentId || null },
  };
  const { hash } = hashValue(CONTEXTS.recoveryState, body);
  return { ledgerSeq: group.ledgerSeq, writeSeq: group.writeSeq, entryCount: entries.length, hash, L: body.L, K: body.K };
};

const normalizeOperations = (operations) => {
  if (!Array.isArray(operations)) throw recoveryError("BAD_REQUEST", "operations must be a list.");
  const order = { "rebuild-cache": 0, "post-correction": 1, "reverse-duplicate": 2, "repost-missing": 3 };
  const list = operations.map((op, i) => {
    const what = `operations[${i}]`;
    if (!op || typeof op !== "object" || !(op.type in order)) throw recoveryError("BAD_REQUEST", `${what}: unknown operation.`);
    if (op.type === "rebuild-cache") {
      exactKeys(op, ["type"], what);
      return { type: op.type };
    }
    if (op.type === "post-correction") {
      exactKeys(op, ["type", "postings"], what);
      if (!Array.isArray(op.postings) || op.postings.length < 2) throw recoveryError("BAD_REQUEST", `${what}: at least two postings.`);
      const postings = op.postings.map((p, j) => {
        exactKeys(p, ["memberId", "deltaMinor"], `${what}.postings[${j}]`);
        if (!OBJECT_ID.test(p.memberId)) throw recoveryError("BAD_REQUEST", `${what}.postings[${j}].memberId malformed.`);
        if (!Number.isSafeInteger(p.deltaMinor) || p.deltaMinor === 0) throw recoveryError("BAD_REQUEST", `${what}.postings[${j}].deltaMinor must be a non-zero safe integer.`);
        return { memberId: p.memberId, deltaMinor: p.deltaMinor };
      });
      if (new Set(postings.map((p) => p.memberId)).size !== postings.length) throw recoveryError("BAD_REQUEST", `${what}: a member appears twice.`);
      if (postings.reduce((acc, p) => acc + BigInt(p.deltaMinor), 0n) !== 0n) throw recoveryError("BAD_REQUEST", `${what}: postings must add up to zero.`);
      return { type: op.type, postings: [...postings].sort((a, b) => (a.memberId < b.memberId ? -1 : 1)) };
    }
    const field = op.type === "reverse-duplicate" ? "entryId" : "expenseId";
    exactKeys(op, ["type", field], what);
    if (!OBJECT_ID.test(op[field])) throw recoveryError("BAD_REQUEST", `${what}.${field} malformed.`);
    return { type: op.type, [field]: op[field] };
  });
  if (list.filter((op) => op.type === "rebuild-cache").length > 1) throw recoveryError("BAD_REQUEST", "rebuild-cache may appear once.");
  // stable order: by kind, then as given
  return list.map((op, i) => ({ op, i })).sort((a, b) => order[a.op.type] - order[b.op.type] || a.i - b.i).map(({ op }) => op);
};

const docView = (doc) => ({
  id: str(doc._id),
  kind: doc.kind,
  source: { type: doc.source.type, id: str(doc.source.id), version: doc.source.version },
  sequence: doc.sequence,
  reverses: str(doc.reverses),
  postings: doc.postings.map((p) => ({ member: str(p.member), deltaMinor: p.deltaMinor })),
  edges: doc.edges.map((e) => ({ from: str(e.from), to: str(e.to), amountMinor: e.amountMinor })),
});

/**
 * @param data     loadSnapshotData(...).data
 * @param request  { incidentId, operations, operatorId, reason, environment, database, registryVersion, commit }
 * @returns {{ packet, packetHash }}
 */
const buildPacket = (data, request) => {
  const { incidentId, operatorId, environment, database } = request;
  if (!INCIDENT_ID.test(incidentId || "")) throw recoveryError("BAD_REQUEST", "incidentId malformed.");
  if (!OPERATOR_ID.test(operatorId || "")) throw recoveryError("BAD_REQUEST", "operatorId malformed (op:<id>).");
  if (!ENVIRONMENTS.includes(environment)) throw recoveryError("BAD_REQUEST", "environment must be production or non-production.");
  if (typeof database !== "string" || !database) throw recoveryError("BAD_REQUEST", "database required.");
  const reason = typeof request.reason === "string" ? request.reason.trim() : "";
  if (reason.length < 3 || reason.length > 500) throw recoveryError("BAD_REQUEST", "reason must be 3–500 characters.");
  const registryVersion = request.registryVersion === undefined ? null : request.registryVersion;
  if (registryVersion !== null && !(Number.isSafeInteger(registryVersion) && registryVersion >= 1)) throw recoveryError("BAD_REQUEST", "registryVersion malformed.");
  const commit = request.commit ? String(request.commit).slice(0, 64) : null;

  const { group, entries, expenses, checkpoints, checkpointReports, recoveryActions, settlements = [] } = data;
  const lock = group.financialLock || {};
  if (lock.state !== "locked") throw recoveryError("NOT_LOCKED", "Recovery needs a locked group (lock it first).");
  const incidentIsOpen = lock.incidentId === incidentId || (lock.relatedIncidents || []).some((r) => r.incidentId === incidentId);
  if (!incidentIsOpen) throw recoveryError("WRONG_INCIDENT", "The incident is not open on this group's lock.");

  const current = reconcileModel({ group, entries, expenses, checkpoints, checkpointReports, recoveryActions, settlements });
  const before = stateOf({ group, entries });
  const operations = normalizeOperations(request.operations || []);
  const currentReport = { reportHash: current.reportHash, report: current.report };
  const base = {
    type: "split-recovery-packet",
    v: 1,
    incidentId,
    groupId: str(group._id),
    database,
    environment,
    registryVersion,
    operatorId,
    reason,
    commit,
    currentReport,
    operations,
  };

  if (operations.length === 0) {
    if (!current.clean) throw recoveryError("PLAN_NOT_CLEAN", "The current reconciliation is not clean: an unlock-only packet is not possible.");
    const packet = {
      ...base,
      steps: [{ step: 1, action: "unlock", preState: { ledgerSeq: before.ledgerSeq, writeSeq: before.writeSeq, entryCount: before.entryCount, hash: before.hash } }],
      vectors: { before: { L: before.L, K: before.K }, after: { L: before.L, K: before.K } },
      expectedPostReconciliationHash: current.reportHash,
    };
    return { packet, packetHash: domainHash(CONTEXTS.recoveryPacket, canonicalize(packet)) };
  }

  // ---- step 1: the planned changes ----
  const memberIds = new Set(group.members.map((m) => str(m._id)));
  const actionId = recoveryObjectId(incidentId, "action:1");
  const planned = [];
  const expenseUpdates = [];
  let correctionIndex = 0;
  const reversed = new Set(entries.filter((e) => e.reverses).map((e) => str(e.reverses)));
  const exists = new Set(entries.map((e) => `${e.source.type}:${str(e.source.id)}:${e.source.version}:${e.kind}`));
  let rebuild = false;
  for (const op of operations) {
    if (op.type === "rebuild-cache") {
      rebuild = true;
    } else if (op.type === "post-correction") {
      for (const p of op.postings) if (!memberIds.has(p.memberId)) throw recoveryError("BAD_REQUEST", `member ${p.memberId} is not in this group.`);
      correctionIndex += 1;
      planned.push(ledger.correctionEntry({ actionId, index: correctionIndex, postings: op.postings }));
    } else if (op.type === "reverse-duplicate") {
      const target = entries.find((e) => str(e._id) === op.entryId);
      if (!target || target.kind !== "expense") throw recoveryError("BAD_REQUEST", "reverse-duplicate needs an expense entry of this group.");
      if (reversed.has(op.entryId)) throw recoveryError("BAD_REQUEST", "that entry is already reversed.");
      const expense = expenses.find((x) => str(x._id) === str(target.source.id));
      if (expense && expense.status === "active" && str(expense.currentLedgerEntry) === op.entryId) throw recoveryError("BAD_REQUEST", "that entry is the expense's current entry, not a duplicate.");
      if (exists.has(`expense:${str(target.source.id)}:${target.source.version}:expense_reversal`)) throw recoveryError("BAD_REQUEST", "a reversal for that expense version already exists.");
      reversed.add(op.entryId);
      planned.push(ledger.reversalOf(target));
    } else {
      const expense = expenses.find((x) => str(x._id) === op.expenseId);
      if (!expense || expense.status !== "active") throw recoveryError("BAD_REQUEST", "repost-missing needs an active expense of this group.");
      const live = entries.filter((e) => e.kind === "expense" && str(e.source.id) === op.expenseId && !reversed.has(str(e._id)));
      if (live.length > 0) throw recoveryError("BAD_REQUEST", "that expense already has an un-reversed entry.");
      if (exists.has(`expense:${op.expenseId}:${expense.version}:expense`)) throw recoveryError("BAD_REQUEST", "an entry for this expense version already exists (it can't be posted twice).");
      let computed;
      try {
        computed = engine.computeExpense({
          amountMinor: expense.amountMinor,
          currency: expense.currency,
          payers: expense.payers.map((p) => ({ memberId: str(p.member), paidMinor: p.paidMinor })),
          splitMethod: expense.splitMethod,
          splitInput: expense.splitInput,
        });
      } catch (error) {
        throw recoveryError("BAD_REQUEST", `the expense's stored input can't be recomputed: ${error.message}`);
      }
      const entry = ledger.expenseEntry({ expenseId: op.expenseId, version: expense.version, nets: computed.nets });
      planned.push(entry);
      expenseUpdates.push({ expenseId: op.expenseId, version: expense.version, entryIndex: planned.length - 1 });
    }
  }
  planned.forEach((entry, i) => {
    entry._id = recoveryObjectId(incidentId, `entry:${i + 1}`);
  });
  const first = group.ledgerSeq + 1;
  const docs = planned.length > 0 ? ledger.buildDocs(group, planned, first, null) : [];
  const updates = expenseUpdates.map((u) => ({ expenseId: u.expenseId, version: u.version, currentLedgerEntry: str(docs[u.entryIndex]._id) }));

  // ---- predicted state after step 1 ----
  const L = ledgerBalances(entries);
  const K1 = new Map(group.members.map((m) => [str(m._id), rebuild ? L.get(str(m._id)) || 0n : BigInt(m.balanceMinor || 0)]));
  const cacheRebuild = rebuild ? group.members.map((m) => ({ member: str(m._id), balanceMinor: out(K1.get(str(m._id))) })).sort((a, b) => (a.member < b.member ? -1 : 1)) : null;
  for (const doc of docs) for (const p of doc.postings) K1.set(str(p.member), (K1.get(str(p.member)) || 0n) + BigInt(p.deltaMinor));
  const groupAfter = {
    ...group,
    ledgerSeq: group.ledgerSeq + docs.length,
    writeSeq: group.writeSeq + 1, // the recovery gate's $inc
    members: group.members.map((m) => ({ ...m, balanceMinor: out(K1.get(str(m._id)) || 0n) })),
  };
  const entriesAfter = [...entries, ...docs];
  const expensesAfter = expenses.map((x) => {
    const u = updates.find((v) => v.expenseId === str(x._id));
    return u ? { ...x, currentLedgerEntry: oid(u.currentLedgerEntry) } : x;
  });
  const actionsAfter = [...recoveryActions, { _id: oid(actionId), group: group._id, ledgerEntryIds: docs.map((d) => d._id) }];
  const post = reconcileModel({ group: groupAfter, entries: entriesAfter, expenses: expensesAfter, checkpoints, checkpointReports, recoveryActions: actionsAfter, settlements });
  if (!post.clean) {
    const codes = [...new Set(post.findings.filter((f) => f.severity !== "warning").map((f) => f.code))].join(",");
    throw recoveryError("PLAN_NOT_CLEAN", `After these operations the reconciliation would still fail (${codes}). No packet produced.`);
  }
  const after = stateOf({ group: groupAfter, entries: entriesAfter });

  const packet = {
    ...base,
    steps: [
      {
        step: 1,
        action: "apply",
        actionId,
        preState: { ledgerSeq: before.ledgerSeq, writeSeq: before.writeSeq, entryCount: before.entryCount, hash: before.hash },
        cacheRebuild,
        entries: docs.map(docView),
        expenseUpdates: updates,
      },
      { step: 2, action: "unlock", preState: { ledgerSeq: after.ledgerSeq, writeSeq: after.writeSeq, entryCount: after.entryCount, hash: after.hash } },
    ],
    vectors: { before: { L: before.L, K: before.K }, after: { L: after.L, K: after.K } },
    expectedPostReconciliationHash: post.reportHash,
  };
  return { packet, packetHash: domainHash(CONTEXTS.recoveryPacket, canonicalize(packet)) };
};

/** Reads the group at one snapshot time and builds the packet. */
const planRecovery = async (groupId, request) => {
  const loaded = await reconciliation.loadSnapshotData(groupId);
  if (loaded.status !== "ok") throw recoveryError("SNAPSHOT_UNAVAILABLE", `Can't read the group consistently (${loaded.reason}).`);
  return buildPacket(loaded.data, request);
};

/** Recomputes a packet file's hash (refuses a non-canonical value). */
const packetHashOf = (packet) => domainHash(CONTEXTS.recoveryPacket, canonicalize(packet));

module.exports = { buildPacket, planRecovery, packetHashOf, stateOf, recoveryObjectId, normalizeOperations };
