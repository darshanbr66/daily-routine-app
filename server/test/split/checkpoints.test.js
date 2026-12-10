/**
 * Split & Settle Phase 4, Step 4.4 — ledger checkpoints (plan §4.5, S1)
 * and the write-path integrity checks (plan §5, P13, R1).
 *
 *  - the checkpoint model: validation, report linkage, unique
 *    { group, sequence }, append-only, no TTL;
 *  - creation: only from a clean run, ≥ 500 entries since the latest
 *    checkpoint, fenced, in the clean recording's transaction, never on a
 *    locked group, all-or-nothing;
 *  - the write path: count, nothing beyond, checkpoint-relative member
 *    check, zero sum — every failure aborts the whole write and locks the
 *    group with the public reference only;
 *  - full reconciliation still recomputes from sequence 1 (R16).
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile: oracle } = require("./helpers/reconcile");
const { seedCorrections, insertCheckpoint } = require("./helpers/checkpoints");

const h = createHarness();
const { base } = h;
let svc;
let ledger;
let rules;
let lockService;
let Checkpoint;
let Report;

before(async () => {
  await h.start();
  svc = require("../../src/services/split/reconciliation.service.js");
  ledger = require("../../src/services/split/ledger.service.js");
  rules = require("../../src/services/split/checkpoint.js");
  lockService = require("../../src/services/split/lock.service.js");
  Checkpoint = h.SplitLedgerCheckpoint;
  Report = h.SplitReconciliationReport;
  for (const [key, first] of [
    ["a", "Asha"],
    ["b", "Bala"],
    ["c", "Chitra"],
    ["d", "Dev"],
    ["e", "Esha"],
  ]) {
    await h.makeUser(key, first, "Test");
  }
});
after(() => h.stop());

const ok = (res, status = 200, code) => h.expectStatus(res, status, code);
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const col = (name) => mongoose.connection.collection(name);
const rawGroup = (id) => col("split_groups").findOne({ _id: oid(id) });
const drift = (g, member, by) => col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m[member]) }, { $inc: { "members.$.balanceMinor": by } });
const fence = async () => true; // stands in for the Step 4.5 lease check
const failingCodes = (run) => [...new Set(run.result.findings.filter((f) => f.severity !== "warning").map((f) => f.code))].sort();
let counter = 0;
/** A unique expense (avoids the duplicate-expense warning). */
const body = (m, overrides = {}) => {
  counter += 1;
  const amount = 1000 + counter;
  return h.expenseBody(m, { description: `Item ${counter}`, amountMinor: amount, payers: [{ memberId: m.a, paidMinor: amount }], ...overrides });
};

/** A group with a few real expenses (a, b, c, d; e left at zero). */
const smallGroup = async () => {
  const g = await h.group("a", ["b", "c", "d", "e"]);
  await h.created("a", g.id, body(g.m));
  await h.created("b", g.id, body(g.m, { payers: [{ memberId: g.m.b, paidMinor: 700 }, { memberId: g.m.c, paidMinor: 300 }], amountMinor: 1000, splitInput: { participants: [g.m.a, g.m.b, g.m.d] } }));
  ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("e")).set("Idempotency-Key", newKey()).send({}));
  return g;
};

/** A group with a valid checkpoint at its current sequence (inserted directly, interval ignored). */
const groupWithCheckpoint = async () => {
  const g = await smallGroup();
  const run = await svc.reconcileGroup(g.id);
  assert.equal(run.status, "clean", JSON.stringify(run.result && run.result.findings));
  const { checkpoint, report } = await insertCheckpoint(run);
  return { ...g, checkpoint, report };
};

/** Everything a write could leave behind. */
const footprint = async (groupId) => {
  const id = oid(groupId);
  const group = await rawGroup(groupId);
  return {
    ledgerSeq: group.ledgerSeq,
    expenseCount: group.expenseCount,
    balances: group.members.map((m) => m.balanceMinor),
    entries: await col("split_ledger_entries").countDocuments({ group: id }),
    expenses: await col("split_expenses").countDocuments({ group: id }),
    revisions: await col("split_expense_revisions").countDocuments({ group: id }),
    activity: await col("split_activities").countDocuments({ group: id, action: { $ne: "group_locked" } }),
    idempotency: await col("split_idempotency_keys").countDocuments({}),
  };
};

/** The write must fail with 423 and the given lock reason, leaving no partial state. */
const expectRefused = async (g, write, reason) => {
  const before = await footprint(g.id);
  const res = await write();
  assert.equal(res.status, 423, JSON.stringify(res.body));
  assert.equal(res.body.code, "GROUP_LOCKED");
  const text = JSON.stringify(res.body);
  assert.doesNotMatch(text, /INC-|cache_drift|reconciliation_failed|ledger_invariant|integrity|checkpoint|count|beyond/i);
  assert.match(text, /R-[0-9A-Z]{4}-[0-9A-Z]{4}/, "the public reference is given");
  const after = await footprint(g.id);
  assert.deepEqual({ ...after, idempotency: 0 }, { ...before, idempotency: 0 }, "nothing partial");
  assert.equal(after.idempotency, before.idempotency, "no idempotency success result");
  const lock = (await rawGroup(g.id)).financialLock;
  assert.equal(lock.state, "locked");
  assert.equal(lock.reason, reason);
  assert.equal(lock.lockedBy, "system");
  return res;
};

/* ================================================================== */

describe("checkpoint model", () => {
  test("a valid checkpoint stores; the index is unique { group, sequence }; no TTL", async () => {
    const g = await groupWithCheckpoint();
    assert.equal(g.checkpoint.sequence, (await rawGroup(g.id)).ledgerSeq);
    assert.equal(g.checkpoint.entryCount, g.checkpoint.sequence);
    assert.equal(String(g.checkpoint.reportId), String(g.report._id));
    assert.equal(g.checkpoint.reportHash, g.report.reportHash);
    assert.deepEqual(rules.checkpointProblems(g.checkpoint, g.report, g.id), []);
    const indexes = await col("split_ledger_checkpoints").indexes();
    const unique = indexes.find((i) => JSON.stringify(i.key) === JSON.stringify({ group: 1, sequence: 1 }));
    assert.equal(unique.unique, true);
    assert.ok(indexes.every((i) => i.expireAfterSeconds === undefined), "no TTL");
    // a second checkpoint at the same sequence (even a valid one) is refused
    await assert.rejects(Checkpoint.create({ ...g.checkpoint, _id: undefined }), (e) => e.code === 11000);
  });

  test("append-only: no update, replace or delete through the model", async () => {
    const g = await groupWithCheckpoint();
    const id = g.checkpoint._id;
    await assert.rejects(Checkpoint.updateOne({ _id: id }, { $set: { sequence: 1 } }));
    await assert.rejects(Checkpoint.findOneAndUpdate({ _id: id }, { $set: { entryCount: 1 } }));
    await assert.rejects(Checkpoint.replaceOne({ _id: id }, {}));
    await assert.rejects(Checkpoint.deleteOne({ _id: id }));
    await assert.rejects(Checkpoint.findOneAndDelete({ _id: id }));
    const doc = await Checkpoint.findById(id);
    doc.balancesHash = "0".repeat(64);
    await assert.rejects(doc.save());
    assert.equal(await Checkpoint.countDocuments({ _id: id }), 1);
  });

  test("validation: content, hashes and report linkage are all enforced", async () => {
    const g = await groupWithCheckpoint();
    const other = await groupWithCheckpoint();
    const failedReport = await (async () => {
      const x = await smallGroup();
      await col("split_groups").updateOne({ _id: oid(x.id), "members._id": oid(x.m.b) }, { $inc: { "members.$.balanceMinor": 1 } });
      const { recorded } = await (async () => {
        const run = await svc.reconcileGroup(x.id);
        return { recorded: await svc.recordResult(run) };
      })();
      return Report.findById(recorded.reportId).lean();
    })();
    const base = { ...g.checkpoint };
    delete base._id;
    delete base.createdAt;
    const rows = base.balances.map((r) => ({ member: r.member, balanceMinor: r.balanceMinor }));
    const rehash = (doc) => ({ ...doc, balancesHash: rules.balancesHashOf(doc) });
    // the existing checkpoint occupies (group, sequence): test at the same content but rely on validation failing first
    const cases = [
      ["altered balance, hash kept", { ...base, balances: rows.map((r, i) => (i === 0 ? { ...r, balanceMinor: r.balanceMinor + 1 } : r)) }, /balancesHash/],
      ["altered balance, hash recomputed", rehash({ ...base, balances: rows.map((r, i) => (i === 0 ? { ...r, balanceMinor: r.balanceMinor + 1 } : r)) }), /ledger vector/],
      ["wrong balancesHash", { ...base, balancesHash: "a".repeat(64) }, /balancesHash/],
      ["entryCount ≠ sequence", { ...base, entryCount: base.sequence + 1 }, /entryCount/],
      ["zero balance row", { ...base, balances: [...rows, { member: new mongoose.Types.ObjectId(), balanceMinor: 0 }] }, /non-zero/],
      ["unsafe amount", { ...base, balances: [{ member: rows[0].member, balanceMinor: 2 ** 60 }] }, /safe integer|non-zero/],
      ["fractional amount", { ...base, balances: [{ member: rows[0].member, balanceMinor: 1.5 }] }, /safe integer|non-zero/],
      ["unsorted rows", { ...base, balances: [...rows].reverse() }, /sorted/],
      ["sequence 0", { ...base, sequence: 0, entryCount: 0 }, /sequence|entryCount/],
      ["missing report", { ...base, reportId: new mongoose.Types.ObjectId() }, /missing/],
      ["report of another group", { ...base, reportId: other.report._id, reportHash: other.report.reportHash }, /another group/],
      ["wrong report hash", { ...base, reportHash: other.report.reportHash }, /reportHash differs/],
      ["failed report", { ...base, reportId: failedReport._id, reportHash: failedReport.reportHash }, /another group|purpose|not a clean/],
      ["cross-group checkpoint (group changed)", rehash({ ...base, group: oid(other.id) }), /another group/],
    ];
    for (const [label, doc, message] of cases) {
      await assert.rejects(Checkpoint.create(doc), (e) => e.name === "ValidationError" && message.test(e.message), label);
    }
    // report at another sequence: a real clean report of this group at an earlier sequence
    const earlier = await Report.create({ ...g.report, _id: undefined, purpose: "pre_unlock" });
    await assert.rejects(Checkpoint.create({ ...base, sequence: base.sequence, reportId: earlier._id }), /purpose/);
  });
});

/* ================================================================== */

describe("checkpoint creation (fenced, with the clean recording)", () => {
  /** A group past the 500-entry interval (seeded, consistent) that reconciles clean. */
  const bigGroup = async (count = 505) => {
    const g = await smallGroup();
    await seedCorrections(g.id, [g.m.a, g.m.b, g.m.c, g.m.d], count);
    return g;
  };

  test("due + fence: report and checkpoint are created together; the next run verifies it; not due again", async () => {
    const g = await bigGroup();
    const run = await svc.reconcileGroup(g.id);
    assert.equal(run.status, "clean", JSON.stringify(run.result.findings));
    const recorded = await svc.recordResult(run, { fence, worker: { owner: "test:1:a", fence: 1 } });
    assert.deepEqual(recorded, { recorded: true, outcome: "clean", checkpoint: { created: true, sequence: run.result.sequence } });
    const cp = await Checkpoint.findOne({ group: oid(g.id) }).lean();
    const report = await Report.findById(cp.reportId).lean();
    assert.equal(report.purpose, "checkpoint");
    assert.equal(report.reportHash, run.result.reportHash);
    assert.equal(cp.sequence, run.result.sequence);
    assert.deepEqual(rules.checkpointProblems(cp, report, g.id), []);
    const stored = await rawGroup(g.id);
    assert.equal(String(stored.lastReconciled.reportId), String(report._id));
    assert.equal(stored.lastReconciledSeq, run.result.sequence);
    assert.equal(stored.financialLock.state, "unlocked");
    // the next full run verifies it against the ledger recomputed from 1
    const again = await svc.reconcileGroup(g.id);
    assert.equal(again.status, "clean");
    assert.deepEqual(again.result.report.checkpoints, [{ sequence: cp.sequence, ok: true }]);
    // not due: fewer than 500 entries since
    await h.created("a", g.id, body(g.m));
    const third = await svc.recordResult(await svc.reconcileGroup(g.id), { fence });
    assert.deepEqual(third, { recorded: true, outcome: "clean" });
    assert.equal(await Checkpoint.countDocuments({ group: oid(g.id) }), 1);
    // 500 more → due again
    await seedCorrections(g.id, [g.m.a, g.m.b], 500);
    const fourth = await svc.recordResult(await svc.reconcileGroup(g.id), { fence });
    assert.equal(fourth.checkpoint.created, true);
    assert.equal(await Checkpoint.countDocuments({ group: oid(g.id) }), 2);
    assert.equal((await svc.reconcileGroup(g.id)).result.report.checkpoints.length, 2);
  });

  test("under the interval (499 since none): no checkpoint", async () => {
    const g = await smallGroup();
    const S = (await rawGroup(g.id)).ledgerSeq;
    await seedCorrections(g.id, [g.m.a, g.m.b], 499 - S);
    const recorded = await svc.recordResult(await svc.reconcileGroup(g.id), { fence });
    assert.deepEqual(recorded, { recorded: true, outcome: "clean" });
    assert.equal(await Checkpoint.countDocuments({ group: oid(g.id) }), 0);
  });

  test("no fence: the clean result is recorded, the checkpoint is not (staged until the Step 4.5 lease)", async () => {
    const g = await bigGroup();
    const recorded = await svc.recordResult(await svc.reconcileGroup(g.id));
    assert.deepEqual(recorded.checkpoint, { created: false, reason: "fence_required" });
    assert.equal(await Checkpoint.countDocuments({ group: oid(g.id) }), 0);
    assert.equal(await Report.countDocuments({ group: oid(g.id) }), 0);
    assert.equal((await rawGroup(g.id)).lastReconciled.reportId, null);
  });

  test("never from a failed, unavailable, stale, fenced-out or altered result; never on a locked group; never unlocks", async () => {
    // failed
    const failed = await bigGroup();
    await col("split_groups").updateOne({ _id: oid(failed.id), "members._id": oid(failed.m.b) }, { $inc: { "members.$.balanceMinor": 1 } });
    const failedRecorded = await svc.recordResult(await svc.reconcileGroup(failed.id), { fence });
    assert.equal(failedRecorded.outcome, "locked");
    assert.equal(failedRecorded.checkpoint, undefined);
    // unavailable
    const g = await bigGroup();
    assert.equal((await svc.recordResult(await svc.reconcileGroup(g.id, { maxDurationMs: -1 }), { fence })).outcome, "not_recordable");
    // fenced out
    const run = await svc.reconcileGroup(g.id);
    assert.equal((await svc.recordResult(run, { fence: async () => false })).outcome, "fenced_out");
    // altered: a figure changed after the run
    const altered = structuredClone(run);
    altered.result.report.vectors.L[0].minor += 1;
    assert.equal((await svc.recordResult(altered, { fence })).outcome, "not_recordable");
    const forged = structuredClone(run);
    forged.result.reportText = forged.result.reportText.replace('"result":"clean"', '"result":"clean" ');
    assert.equal((await svc.recordResult(forged, { fence })).outcome, "not_recordable");
    // stale
    await h.created("a", g.id, body(g.m));
    assert.equal((await svc.recordResult(run, { fence })).outcome, "stale");
    for (const id of [failed.id, g.id]) {
      assert.equal(await Checkpoint.countDocuments({ group: oid(id) }), 0);
      assert.equal(await Report.countDocuments({ group: oid(id), purpose: "checkpoint" }), 0);
    }
    // locked group: clean result recorded, no checkpoint, still locked
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1" });
    const locked = await svc.recordResult(await svc.reconcileGroup(g.id), { fence });
    assert.deepEqual(locked.checkpoint, { created: false, reason: "group_locked" });
    assert.equal(await Checkpoint.countDocuments({ group: oid(g.id) }), 0);
    assert.equal((await rawGroup(g.id)).financialLock.state, "locked");
  });

  test("atomic: a failure while storing the checkpoint leaves no report, no checkpoint, no lastReconciled change", async () => {
    const g = await bigGroup();
    const before = await rawGroup(g.id);
    const run = await svc.reconcileGroup(g.id);
    const original = Checkpoint.create;
    Checkpoint.create = async () => {
      throw new Error("injected checkpoint failure");
    };
    try {
      await assert.rejects(svc.recordResult(run, { fence }), /injected checkpoint failure/);
    } finally {
      Checkpoint.create = original;
    }
    assert.equal(await Report.countDocuments({ group: oid(g.id) }), 0);
    assert.equal(await Checkpoint.countDocuments({ group: oid(g.id) }), 0);
    const after = await rawGroup(g.id);
    assert.deepEqual(after.lastReconciled, before.lastReconciled);
    assert.equal(after.lastReconciledSeq, before.lastReconciledSeq);
  });

  test("checkpoint creation racing expense writes: exact-sequence checkpoint or stale, every write commits, no lock", async () => {
    const g = await bigGroup();
    const run = await svc.reconcileGroup(g.id);
    assert.equal(run.status, "clean");
    const writes = Array.from({ length: 4 }, (_, i) => h.createRetrying(["a", "b"][i % 2], g.id, body(g.m, { splitInput: { participants: [g.m.a, g.m.b, g.m.c] } })));
    const [recorded, ...results] = await Promise.all([svc.recordResult(run, { fence }), ...writes]);
    for (const res of results) assert.equal(res.status, 201, JSON.stringify(res.body));
    const checkpoints = await Checkpoint.find({ group: oid(g.id) }).lean();
    if (recorded.outcome === "clean") {
      assert.equal(recorded.checkpoint.created, true);
      assert.equal(checkpoints.length, 1);
      assert.equal(checkpoints[0].sequence, run.result.sequence, "at the snapshot's exact sequence");
    } else {
      assert.equal(recorded.outcome, "stale");
      assert.equal(checkpoints.length, 0);
      assert.equal(await Report.countDocuments({ group: oid(g.id) }), 0);
    }
    assert.equal((await rawGroup(g.id)).financialLock.state, "unlocked");
    await oracle(g.id);
    const after = await svc.reconcileGroup(g.id);
    assert.equal(after.status, "clean", JSON.stringify(after.result.findings));
    assert.ok(after.result.report.checkpoints.every((c) => c.ok));
  });

  test("concurrent recordings of the same clean run: exactly one checkpoint and one checkpoint report", async () => {
    const g = await bigGroup();
    const runs = await Promise.all([svc.reconcileGroup(g.id), svc.reconcileGroup(g.id), svc.reconcileGroup(g.id)]);
    const results = await Promise.all(runs.map((run) => svc.recordResult(run, { fence })));
    assert.ok(results.every((r) => r.recorded && r.outcome === "clean"), JSON.stringify(results));
    assert.equal(results.filter((r) => r.checkpoint && r.checkpoint.created).length, 1);
    assert.equal(await Checkpoint.countDocuments({ group: oid(g.id) }), 1);
    assert.equal(await Report.countDocuments({ group: oid(g.id), purpose: "checkpoint" }), 1);
  });
});

/* ================================================================== */

describe("write path: clean writes with and without a checkpoint", () => {
  test("no checkpoint: the full member sum is used; writes succeed and reconcile", async () => {
    const g = await smallGroup();
    await h.created("a", g.id, body(g.m));
    await oracle(g.id);
    assert.equal((await svc.reconcileGroup(g.id)).status, "clean");
  });

  test("with a valid checkpoint: it is used; create, edit, delete, restore, multiple payers all succeed", async () => {
    const g = await groupWithCheckpoint();
    const S = (await rawGroup(g.id)).ledgerSeq;
    await mongoose.connection.transaction(async (session) => {
      const loaded = await ledger.loadCheckpoint(session, oid(g.id), S + 1);
      assert.equal(loaded.checkpoint.sequence, S);
      assert.deepEqual(loaded.problems, []);
    });
    const created = (await h.created("a", g.id, body(g.m, { amountMinor: 3000, payers: [{ memberId: g.m.a, paidMinor: 1000 }, { memberId: g.m.b, paidMinor: 2000 }], splitInput: { participants: [g.m.a, g.m.b, g.m.c, g.m.d] } }))).expense;
    const edited = ok(await h.edit("a", g.id, created.id, h.editable(created, { amountMinor: 3001, payers: [{ memberId: g.m.a, paidMinor: 1001 }, { memberId: g.m.b, paidMinor: 2000 }] }))).data.expense;
    const deleted = ok(await h.del("a", g.id, edited.id, edited.version)).data.expense;
    ok(await h.restore("a", g.id, deleted.id, deleted.version));
    await oracle(g.id);
    const run = await svc.reconcileGroup(g.id);
    assert.equal(run.status, "clean", JSON.stringify(run.result.findings));
    assert.deepEqual(run.result.report.checkpoints, [{ sequence: S, ok: true }]);
    assert.equal((await rawGroup(g.id)).financialLock.state, "unlocked");
  });

  test("another group's checkpoint is never used; a former member at zero changes nothing", async () => {
    const one = await groupWithCheckpoint();
    const two = await smallGroup();
    await mongoose.connection.transaction(async (session) => {
      const loaded = await ledger.loadCheckpoint(session, oid(two.id), 1000);
      assert.equal(loaded.checkpoint, null);
    });
    await h.created("a", two.id, body(two.m));
    await h.created("a", one.id, body(one.m));
    for (const g of [one, two]) assert.equal((await svc.reconcileGroup(g.id)).status, "clean");
  });

  test("former member with non-zero history: absent from the checkpoint (0), checked like any member, drift on them fails", async () => {
    const g = await h.group("a", ["b", "c", "d", "e"]);
    // e: +500 in one expense, −500 in the other → balance 0, then leaves
    await h.created("e", g.id, body(g.m, { amountMinor: 1000, payers: [{ memberId: g.m.e, paidMinor: 1000 }], splitInput: { participants: [g.m.a, g.m.e] } }));
    await h.created("a", g.id, body(g.m, { amountMinor: 1000, payers: [{ memberId: g.m.a, paidMinor: 1000 }], splitInput: { participants: [g.m.a, g.m.e] } }));
    ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("e")).set("Idempotency-Key", newKey()).send({}));
    const run = await svc.reconcileGroup(g.id);
    assert.equal(run.status, "clean", JSON.stringify(run.result.findings));
    const { checkpoint } = await insertCheckpoint(run);
    assert.ok(!checkpoint.balances.some((r) => String(r.member) === g.m.e), "a zero balance isn't stored");
    const check = async () => {
      const group = await col("split_groups").findOne({ _id: oid(g.id) });
      let out;
      await mongoose.connection.transaction(async (session) => {
        out = await ledger.memberCheck(session, group, group.ledgerSeq + 1, [g.m.a, g.m.e].sort());
      });
      return out;
    };
    // the former member's postings before the checkpoint are covered by it; none after → 0 = cache
    assert.deepEqual(await check(), { ok: true, checkpointInvalid: false });
    // the same member without a checkpoint: Σ from sequence 1 = +500 − 500 = 0
    await mongoose.connection.transaction(async (session) => {
      const sums = await ledger.memberSums(session, oid(g.id), 0, checkpoint.sequence + 1, [g.m.e]);
      assert.equal(sums.get(g.m.e), 0n);
    });
    await drift(g, "e", 1);
    await drift(g, "b", -1);
    assert.deepEqual(await check(), { ok: false, checkpointInvalid: false });
  });

  test("parallel writes on a checkpointed group: all commit, no lock, cache = ledger", async () => {
    const g = await groupWithCheckpoint();
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => h.createRetrying(["a", "b", "c"][i % 3], g.id, body(g.m, { splitInput: { participants: [g.m.a, g.m.b, g.m.c, g.m.d] } }))));
    for (const res of results) assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal((await rawGroup(g.id)).financialLock.state, "unlocked");
    await oracle(g.id);
    assert.equal((await svc.reconcileGroup(g.id)).status, "clean");
  });
});

/* ================================================================== */

describe("write path: every check fails closed", () => {

  test("A count: a missing entry (gap) → reconciliation_failed", async () => {
    const g = await smallGroup();
    const first = await col("split_ledger_entries").findOne({ group: oid(g.id) }, { sort: { sequence: 1 } });
    await col("split_ledger_entries").deleteOne({ _id: first._id });
    await expectRefused(g, () => h.create("a", g.id, body(g.m)), "reconciliation_failed");
  });

  test("A count: an extra entry below the next sequence (duplicate content at sequence 0) → reconciliation_failed", async () => {
    const g = await smallGroup();
    const first = await col("split_ledger_entries").findOne({ group: oid(g.id) }, { sort: { sequence: 1 } });
    await col("split_ledger_entries").insertOne({ ...first, _id: new mongoose.Types.ObjectId(), sequence: 0, source: { ...first.source, version: 900 } });
    await expectRefused(g, () => h.create("a", g.id, body(g.m)), "reconciliation_failed");
  });

  test("B beyond: an entry already at the next or a later sequence → reconciliation_failed (before the unique index)", async () => {
    for (const offset of [1, 5]) {
      const g = await smallGroup();
      const S = (await rawGroup(g.id)).ledgerSeq;
      const last = await col("split_ledger_entries").findOne({ group: oid(g.id), sequence: S });
      await col("split_ledger_entries").insertOne({ ...last, _id: new mongoose.Types.ObjectId(), sequence: S + offset, source: { ...last.source, version: 900 } });
      await expectRefused(g, () => h.create("a", g.id, body(g.m)), "reconciliation_failed");
    }
  });

  test("C member: one paisa of drift on a touched member → cache_drift; offsetting drift too", async () => {
    const one = await smallGroup();
    await drift(one, "b", 1);
    await drift(one, "d", -1); // Σ cache stays 0: only the member check can see it
    await expectRefused(one, () => h.create("a", one.id, body(one.m)), "cache_drift");
    const two = await smallGroup();
    await drift(two, "a", 100);
    await drift(two, "c", -100);
    await expectRefused(two, () => h.create("a", two.id, body(two.m)), "cache_drift");
  });

  test("C member, relative to a checkpoint: drift after the checkpoint is found", async () => {
    const g = await groupWithCheckpoint();
    await h.created("a", g.id, body(g.m));
    await drift(g, "c", 3);
    await drift(g, "d", -3);
    await expectRefused(g, () => h.create("b", g.id, body(g.m, { payers: [{ memberId: g.m.b, paidMinor: 5000 }], amountMinor: 5000, splitInput: { participants: [g.m.b, g.m.c] } })), "cache_drift");
  });

  test("C member: an unsafe cached balance → refused", async () => {
    const g = await smallGroup();
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.b) }, { $set: { "members.$.balanceMinor": 2 ** 53 + 2 } });
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.c) }, { $set: { "members.$.balanceMinor": -(2 ** 53) - 2 } });
    const res = await h.create("a", g.id, body(g.m));
    assert.equal(res.status, 423);
    assert.equal((await rawGroup(g.id)).financialLock.state, "locked");
  });

  test("checkpoint integrity: altered balances, altered hash, missing report, report of another group → reconciliation_failed", async () => {
    const corruptions = [
      ["balance changed, hash kept", async (g) => col("split_ledger_checkpoints").updateOne({ _id: g.checkpoint._id }, { $inc: { "balances.0.balanceMinor": 1 } })],
      [
        "balance changed, hash recomputed (report linkage catches it)",
        async (g) => {
          const cp = await col("split_ledger_checkpoints").findOne({ _id: g.checkpoint._id });
          const balances = cp.balances.map((r, i) => (i === 0 ? { ...r, balanceMinor: r.balanceMinor + 1 } : r));
          await col("split_ledger_checkpoints").updateOne({ _id: cp._id }, { $set: { balances, balancesHash: rules.balancesHashOf({ ...cp, balances }) } });
        },
      ],
      ["balancesHash changed", async (g) => col("split_ledger_checkpoints").updateOne({ _id: g.checkpoint._id }, { $set: { balancesHash: "b".repeat(64) } })],
      ["report deleted", async (g) => col("split_reconciliation_reports").deleteOne({ _id: g.report._id })],
      [
        "report of another group",
        async (g) => {
          const other = await groupWithCheckpoint();
          await col("split_ledger_checkpoints").updateOne({ _id: g.checkpoint._id }, { $set: { reportId: other.report._id, reportHash: other.report.reportHash } });
        },
      ],
      ["report hash changed", async (g) => col("split_reconciliation_reports").updateOne({ _id: g.report._id }, { $set: { reportHash: "c".repeat(64) } })],
    ];
    for (const [label, corrupt] of corruptions) {
      const g = await groupWithCheckpoint();
      await corrupt(g);
      await expectRefused(g, () => h.create("a", g.id, body(g.m)), "reconciliation_failed");
      assert.ok(true, label);
    }
  });

  test("a checkpoint at or beyond the next sequence (raw, even with a real report) → reconciliation_failed, never skipped", async () => {
    for (const offset of [1, 3]) {
      const g = await groupWithCheckpoint();
      const cp = await col("split_ledger_checkpoints").findOne({ _id: g.checkpoint._id });
      await col("split_ledger_checkpoints").insertOne({ ...cp, _id: new mongoose.Types.ObjectId(), sequence: cp.sequence + offset, entryCount: cp.sequence + offset });
      await expectRefused(g, () => h.create("a", g.id, body(g.m)), "reconciliation_failed");
    }
  });

  test("another group's checkpoint copied into this group (group rewritten, hash recomputed) → reconciliation_failed", async () => {
    const g = await smallGroup(); // no checkpoint of its own
    const other = await groupWithCheckpoint();
    const cp = await col("split_ledger_checkpoints").findOne({ _id: other.checkpoint._id });
    const copy = { ...cp, _id: new mongoose.Types.ObjectId(), group: oid(g.id), sequence: 1, entryCount: 1 };
    await col("split_ledger_checkpoints").insertOne({ ...copy, balancesHash: rules.balancesHashOf(copy) });
    await expectRefused(g, () => h.create("a", g.id, body(g.m)), "reconciliation_failed");
  });

  test("C member: fractional postings that cancel out (+0.5 / −0.5) are not accepted → ledger corruption, reconciliation_failed", async () => {
    const g = await smallGroup();
    const entries = await col("split_ledger_entries").find({ group: oid(g.id) }).sort({ sequence: 1 }).toArray();
    // member a's postings in two entries shifted by ±0.5: Σ for a is unchanged and integral
    const touch = async (entry, by) => {
      const postings = entry.postings.map((p) => (String(p.member) === g.m.a ? { ...p, deltaMinor: p.deltaMinor + by } : p));
      await col("split_ledger_entries").updateOne({ _id: entry._id }, { $set: { postings } });
    };
    const withA = entries.filter((e) => e.postings.some((p) => String(p.member) === g.m.a));
    assert.ok(withA.length >= 2);
    await touch(withA[0], 0.5);
    await touch(withA[1], -0.5);
    await expectRefused(g, () => h.create("a", g.id, body(g.m)), "reconciliation_failed");
  });

  test("rollback on a checkpointed group: a failure after the checks passed leaves nothing and the next write succeeds", async () => {
    const g = await groupWithCheckpoint();
    const before = await footprint(g.id);
    ledger.failNextAppendForTest("error");
    const res = await h.create("a", g.id, body(g.m));
    assert.equal(res.status, 500);
    assert.deepEqual({ ...(await footprint(g.id)), idempotency: 0 }, { ...before, idempotency: 0 });
    assert.equal((await rawGroup(g.id)).financialLock.state, "unlocked");
    await h.created("a", g.id, body(g.m));
    assert.equal((await svc.reconcileGroup(g.id)).status, "clean");
  });

  test("a checkpoint at the base: no posting since it → check C compares the checkpoint itself with the cache", async () => {
    const g = await groupWithCheckpoint();
    await drift(g, "a", 7);
    await drift(g, "b", -7);
    await expectRefused(g, () => h.create("a", g.id, body(g.m, { splitInput: { participants: [g.m.a, g.m.b] } })), "cache_drift");
  });

  test("a checkpoint consistent with a tampered earlier entry passes the write path but not the full reconciliation", async () => {
    const g = await groupWithCheckpoint();
    // swap amounts between two members inside an entry BEFORE the checkpoint: every total the write path
    // uses (checkpoint balances + later entries = cache) still holds
    const entry = await col("split_ledger_entries").findOne({ group: oid(g.id), sequence: 1 });
    const p = entry.postings;
    await col("split_ledger_entries").updateOne({ _id: entry._id }, { $set: { postings: [{ ...p[0], deltaMinor: p[1].deltaMinor }, { ...p[1], deltaMinor: p[0].deltaMinor }, ...p.slice(2)] } });
    await h.created("a", g.id, body(g.m));
    const run = await svc.reconcileGroup(g.id);
    assert.ok(failingCodes(run).includes("R16"), failingCodes(run).join(","));
  });

  test("D zero sum: drift on members the write doesn't touch, Σ cache ≠ 0 → aborted, ledger_invariant (existing check)", async () => {
    const g = await smallGroup();
    await drift(g, "d", 1);
    const before = await footprint(g.id);
    const res = await h.create("a", g.id, body(g.m, { splitInput: { participants: [g.m.a, g.m.b] } }));
    assert.equal(res.status, 500);
    assert.deepEqual(Object.keys(res.body).sort(), ["code", "message", "success"]);
    const after = await footprint(g.id);
    assert.deepEqual({ ...after, idempotency: 0 }, { ...before, idempotency: 0 });
    assert.equal((await rawGroup(g.id)).financialLock.reason, "ledger_invariant");
  });

  test("edit, delete and restore are checked too; multiple payers and several touched members", async () => {
    for (const action of ["edit", "delete", "restore"]) {
      const g = await smallGroup();
      let expense = (await h.created("a", g.id, body(g.m, { amountMinor: 2000, payers: [{ memberId: g.m.a, paidMinor: 1500 }, { memberId: g.m.b, paidMinor: 500 }] }))).expense;
      if (action === "restore") expense = ok(await h.del("a", g.id, expense.id, expense.version)).data.expense;
      await drift(g, "b", 2);
      await drift(g, "d", -2);
      const write = {
        edit: () => h.edit("a", g.id, expense.id, h.editable(expense, { amountMinor: 2001, payers: [{ memberId: g.m.a, paidMinor: 1501 }, { memberId: g.m.b, paidMinor: 500 }] })),
        delete: () => h.del("a", g.id, expense.id, expense.version),
        restore: () => h.restore("a", g.id, expense.id, expense.version),
      }[action];
      await expectRefused(g, write, "cache_drift");
      const stored = await col("split_expenses").findOne({ _id: oid(expense.id) });
      assert.equal(stored.version, expense.version, `${action}: expense unchanged`);
    }
  });

  test("idempotent replay of a refused write is refused again and creates nothing", async () => {
    const g = await smallGroup();
    await drift(g, "b", 5);
    await drift(g, "c", -5);
    const key = newKey();
    const request = body(g.m);
    await expectRefused(g, () => h.create("a", g.id, request, key), "cache_drift");
    const lock = (await rawGroup(g.id)).financialLock;
    const replay = await h.create("a", g.id, request, key);
    assert.equal(replay.status, 423);
    assert.equal(await col("split_expenses").countDocuments({ group: oid(g.id), description: request.description }), 0);
    const after = (await rawGroup(g.id)).financialLock;
    for (const field of ["incidentId", "publicRef", "reason", "lockedAt", "lockedBy"]) assert.deepEqual(after[field], lock[field], field);
  });

  test("an already-locked group keeps its original lock details when an integrity failure is attached", async () => {
    const expenseService = require("../../src/services/split/expense.service.js");
    const g = await smallGroup();
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1" });
    const original = (await rawGroup(g.id)).financialLock;
    // the integrity error as ledger.append throws it, reaching the lock handler after a lock landed
    const integrity = ledger.ledgerInvariant("Ledger integrity check failed before append.");
    integrity.integrityLock = "cache_drift";
    const error = await expenseService
      .withLedgerLock(g.id, async () => {
        throw integrity;
      })
      .catch((e) => e);
    assert.equal(error.status, 423);
    assert.equal(error.code, "GROUP_LOCKED");
    assert.doesNotMatch(JSON.stringify(error.details || {}), /INC-|cache_drift|op:/);
    const lock = (await rawGroup(g.id)).financialLock;
    for (const field of ["reason", "lockedAt", "lockedBy", "lockedByOperatorId", "incidentId", "publicRef"]) assert.deepEqual(lock[field], original[field], field);
    assert.equal(lock.relatedIncidents.length, 1);
    assert.equal(lock.relatedIncidents[0].reason, "cache_drift");
  });
});

/* ================================================================== */

describe("Step 4.2 protections after a write-path lock", () => {
  test("no figures, receipts 423, no internal details; verification metadata untouched; reconciliation never unlocks", async () => {
    const g = await smallGroup();
    await svc.recordResult(await svc.reconcileGroup(g.id)); // verified once
    const verified = await rawGroup(g.id);
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.a) }, { $inc: { "members.$.balanceMinor": 4 } });
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.d) }, { $inc: { "members.$.balanceMinor": -4 } });
    await expectRefused(g, () => h.create("a", g.id, body(g.m)), "cache_drift");
    const views = [
      ok(await h.api().get(`${base}/groups/${g.id}`).set(h.as("b"))).data,
      ok(await h.api().get(`${base}/groups`).set(h.as("b"))).data,
      ok(await h.api().get(`${base}/groups/${g.id}/expenses`).set(h.as("c"))).data,
      ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("d"))).data,
    ];
    assert.equal(views[0].balanceStatus, "locked");
    assert.ok(views[0].members.every((m) => m.balanceMinor === null));
    assert.ok(views[2].items.every((x) => x.financialsHidden && x.amountMinor === null));
    assert.equal(views[3].reconciliation.state, "under_review");
    for (const v of views) assert.doesNotMatch(JSON.stringify(v), /INC-|cache_drift|reconciliation_failed/);
    const after = await rawGroup(g.id);
    assert.deepEqual(after.lastReconciled, verified.lastReconciled);
    // a reconciliation now fails (drift) and attaches; never unlocks
    const recorded = await svc.recordResult(await svc.reconcileGroup(g.id), { fence });
    assert.equal(recorded.outcome, "attached");
    assert.equal((await rawGroup(g.id)).financialLock.reason, "cache_drift");
  });
});
