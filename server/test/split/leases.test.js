/**
 * Split & Settle Phase 4, Step 4.5 — fenced worker leases and the
 * scheduled reconciliation worker (plan §4.6, §7, P2, P14, R2, S2).
 *
 *  - leases: one holder at a time; the fence strictly increases and never
 *    resets; expiry by the DATABASE clock; renewal and the fence write fail
 *    once the lease is lost;
 *  - the worker: a paused worker that lost its lease records nothing (no
 *    report, checkpoint, lastReconciled or lock); a failed renewal stops the
 *    run; two workers on one group → one run; fenced runs create
 *    checkpoints; due-group selection; start-up gates (both flags + the
 *    snapshot probe), off by default.
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { seedCorrections } = require("./helpers/checkpoints");

const h = createHarness();
const { base } = h;
let leases;
let scheduler;
let svc;

before(async () => {
  await h.start();
  leases = require("../../src/services/split/leases.js");
  scheduler = require("../../src/services/split/reconciliation.scheduler.js");
  svc = require("../../src/services/split/reconciliation.service.js");
  await require("../../src/models/split/SplitJobLease.js").init();
  for (const [key, first] of [
    ["a", "Asha"],
    ["b", "Bala"],
    ["c", "Chitra"],
    ["d", "Dev"],
  ]) {
    await h.makeUser(key, first, "Test");
  }
});
after(async () => {
  scheduler.stop();
  delete process.env.SPLIT_RECONCILE_WORKER_ENABLED;
  await h.stop();
});

const ok = (res, status = 200, code) => h.expectStatus(res, status, code);
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const col = (name) => mongoose.connection.collection(name);
const rawGroup = (id) => col("split_groups").findOne({ _id: oid(id) });
const rawLease = (id) => col("split_job_leases").findOne({ _id: id });
const expire = (id) => col("split_job_leases").updateOne({ _id: id }, { $set: { expiresAt: new Date(Date.now() - 60_000) } });
const drift = (g, member, by) => col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m[member]) }, { $inc: { "members.$.balanceMinor": by } });
const reports = (g) => col("split_reconciliation_reports").countDocuments({ group: oid(g.id) });
let counter = 0;
const body = (m) => {
  counter += 1;
  const amount = 2000 + counter;
  return h.expenseBody(m, { description: `Lease item ${counter}`, amountMinor: amount, payers: [{ memberId: m.a, paidMinor: amount }] });
};
/** A group with two real expenses (two ledger entries). */
const twoEntries = async () => {
  const g = await h.group();
  await h.created("a", g.id, body(g.m));
  await h.created("b", g.id, body(g.m));
  return g;
};
let leaseN = 0;
const freshId = () => `test:lease:${(leaseN += 1)}`;

describe("leases (S2)", () => {
  test("one holder at a time; the fence strictly increases and never resets", async () => {
    const id = freshId();
    const first = await leases.acquire(id, { owner: "w1" });
    assert.equal(first.fence, 1);
    assert.equal(await leases.acquire(id, { owner: "w2" }), null, "held → second worker gives up");
    assert.equal(await leases.acquire(id, { owner: "w1" }), null, "even the same owner can't re-acquire a held lease");

    await leases.release(first);
    const second = await leases.acquire(id, { owner: "w2" });
    assert.equal(second.fence, 2);
    await expire(id);
    const third = await leases.acquire(id, { owner: "w1" });
    assert.equal(third.fence, 3);
    await leases.release(third);
    const fourth = await leases.acquire(id, { owner: "w1" });
    assert.equal(fourth.fence, 4);
    const doc = await rawLease(id);
    assert.equal(doc.owner, "w1");
    assert.ok(doc.expiresAt > doc.acquiredAt);
  });

  test("expiry, renewal and the fence write use the lease state, not the caller's clock", async () => {
    const id = freshId();
    const lease = await leases.acquire(id, { owner: "w1" });
    assert.equal(await leases.renew(lease), true);
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => assert.equal(await leases.fenceWrite(session, lease), true));
    } finally {
      await session.endSession();
    }
    // expired by the database clock → renew and fence both fail
    await expire(id);
    assert.equal(await leases.renew(lease), false);
    const s2 = await mongoose.startSession();
    try {
      await s2.withTransaction(async () => assert.equal(await leases.fenceWrite(s2, lease), false));
    } finally {
      await s2.endSession();
    }
    // taken over → the old holder's fence is stale even if it hasn't expired for them
    const taker = await leases.acquire(id, { owner: "w2" });
    assert.equal(taker.fence, lease.fence + 1);
    assert.equal(await leases.renew(lease), false);
    // a release by the former holder doesn't touch the new holder's lease
    await leases.release(lease);
    assert.equal((await rawLease(id)).owner, "w2");
    assert.equal(await leases.renew(taker), true);
  });

  test("no TTL index on split_job_leases", async () => {
    const indexes = await col("split_job_leases").indexes();
    assert.ok(indexes.every((ix) => ix.expireAfterSeconds === undefined));
  });
});

describe("worker runs (fenced)", () => {
  test("a clean run records lastReconciled and releases its lease", async () => {
    const g = await twoEntries();
    const result = await scheduler.runGroup(g.id, { owner: "w-clean" });
    assert.equal(result.outcome, "clean");
    const group = await rawGroup(g.id);
    assert.equal(group.lastReconciled.sequence, group.ledgerSeq);
    const lease = await rawLease(leases.reconcileLeaseId(g.id));
    assert.equal(lease.owner, "w-clean");
    assert.ok(lease.expiresAt <= new Date(Date.now() + 1000), "released");
    assert.ok(lease.renewedAt, "the fence write touched the lease");
  });

  test("a failed run locks with the worker's owner and fence on the report", async () => {
    const g = await twoEntries();
    await drift(g, "c", 5);
    const result = await scheduler.runGroup(g.id, { owner: "w-fail" });
    assert.equal(result.outcome, "locked");
    const report = await col("split_reconciliation_reports").findOne({ group: oid(g.id), purpose: "failure" });
    assert.equal(report.worker.owner, "w-fail");
    assert.equal(report.worker.fence, (await rawLease(leases.reconcileLeaseId(g.id))).fence);
    assert.equal((await rawGroup(g.id)).financialLock.state, "locked");
  });

  test("a paused worker that lost its lease records nothing (clean, failed, checkpoint)", async () => {
    // failed run: the takeover happens between the snapshot and the record
    const g = await twoEntries();
    await drift(g, "c", 7);
    const before = await rawGroup(g.id);
    const result = await scheduler.runGroup(g.id, {
      owner: "w-paused",
      beforeRecord: async (lease) => {
        await expire(lease.id);
        assert.ok(await leases.acquire(lease.id, { owner: "w-new" }));
      },
    });
    assert.equal(result.outcome, "fenced_out");
    const after = await rawGroup(g.id);
    assert.equal(after.financialLock.state, "unlocked", "no lock");
    assert.equal(after.writeSeq, before.writeSeq);
    assert.equal(await reports(g), 0, "no report");

    // clean run: lastReconciled untouched
    const c = await twoEntries();
    const cleanResult = await scheduler.runGroup(c.id, {
      owner: "w-paused",
      beforeRecord: async (lease) => {
        await expire(lease.id);
        await leases.acquire(lease.id, { owner: "w-new" });
      },
    });
    assert.equal(cleanResult.outcome, "fenced_out");
    assert.equal((await rawGroup(c.id)).lastReconciled.at, null);

    // due checkpoint: none created
    const k = await h.group();
    await seedCorrections(k.id, [k.m.a, k.m.b, k.m.c], 500);
    const kResult = await scheduler.runGroup(k.id, {
      owner: "w-paused",
      beforeRecord: async (lease) => {
        await expire(lease.id);
        await leases.acquire(lease.id, { owner: "w-new" });
      },
    });
    assert.equal(kResult.outcome, "fenced_out");
    assert.equal(await col("split_ledger_checkpoints").countDocuments({ group: oid(k.id) }), 0);
    assert.equal(await reports(k), 0);
  });

  test("a failed renewal stops the run immediately; nothing is recorded", async () => {
    const g = await twoEntries();
    await drift(g, "b", 3);
    let entries = 0;
    const result = await scheduler.runGroup(g.id, {
      owner: "w-renew",
      renewMs: 20,
      hooks: {
        onEntry: async () => {
          entries += 1;
          if (entries === 1) {
            // another worker takes the lease; the next renewal fails
            await col("split_job_leases").updateOne({ _id: leases.reconcileLeaseId(g.id) }, { $set: { owner: "w-thief" }, $inc: { fence: 1 } });
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
        },
      },
    });
    assert.equal(result.outcome, "lease_lost");
    assert.equal(entries, 1, "the run stopped before reading the next entry");
    assert.equal((await rawGroup(g.id)).financialLock.state, "unlocked");
    assert.equal(await reports(g), 0);
    assert.equal((await rawLease(leases.reconcileLeaseId(g.id))).owner, "w-thief", "the lost lease is not released");
  });

  test("two workers on one group at once → one run, the other skips", async () => {
    const g = await twoEntries();
    await drift(g, "d", 11);
    const results = await Promise.all([scheduler.runGroup(g.id, { owner: "w-A" }), scheduler.runGroup(g.id, { owner: "w-B" })]);
    const outcomes = results.map((r) => r.outcome).sort();
    assert.ok(
      JSON.stringify(outcomes) === JSON.stringify(["lease_held", "locked"]) ||
        // both may run one after the other when the first finishes before the second starts:
        // the second then sees the lock and the identical failure → duplicate
        JSON.stringify(outcomes) === JSON.stringify(["duplicate", "locked"]),
      JSON.stringify(outcomes)
    );
    assert.equal(await col("split_reconciliation_reports").countDocuments({ group: oid(g.id), purpose: "failure" }), 1, "one failure report");
  });

  test("a fenced clean run creates the due checkpoint (activated by the worker)", async () => {
    const g = await h.group();
    await seedCorrections(g.id, [g.m.a, g.m.b, g.m.c], 500);
    const result = await scheduler.runGroup(g.id, { owner: "w-cp" });
    assert.equal(result.outcome, "clean");
    assert.deepEqual(result.checkpoint, { created: true, sequence: 500 });
    const cp = await col("split_ledger_checkpoints").findOne({ group: oid(g.id) });
    assert.equal(cp.sequence, 500);
    const group = await rawGroup(g.id);
    assert.equal(String(group.lastReconciled.reportId), String(cp.reportId));
    // a later write passes the checkpoint-relative member check
    await h.created("a", g.id, body(g.m));
  });

  test("a locked group: a clean run is recorded but never unlocks; no checkpoint", async () => {
    const g = await h.group();
    await seedCorrections(g.id, [g.m.a, g.m.b, g.m.c], 500);
    await require("../../src/services/split/lock.service.js").lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    const result = await scheduler.runGroup(g.id, { owner: "w-locked" });
    assert.equal(result.outcome, "clean");
    assert.deepEqual(result.checkpoint, { created: false, reason: "group_locked" });
    assert.equal((await rawGroup(g.id)).financialLock.state, "locked");
  });
});

describe("selection and start-up gates", () => {
  test("due groups: never reconciled, moved on, older than 24 h; not fresh, not deleted", async () => {
    const fresh = await twoEntries();
    await scheduler.runGroup(fresh.id, { owner: "w-sel" });
    const moved = await twoEntries();
    await scheduler.runGroup(moved.id, { owner: "w-sel" });
    await h.created("a", moved.id, body(moved.m));
    const old = await twoEntries();
    await scheduler.runGroup(old.id, { owner: "w-sel" });
    await col("split_groups").updateOne({ _id: oid(old.id) }, { $set: { "lastReconciled.at": new Date(Date.now() - 25 * 3600 * 1000) } });
    const never = await twoEntries();
    const gone = await h.group();
    ok(await h.api().delete(`${base}/groups/${gone.id}`).set(h.as("a")));

    const due = await scheduler.selectDueGroups(10_000);
    assert.ok(due.includes(moved.id), "ledger moved on");
    assert.ok(due.includes(old.id), "older than 24 h");
    assert.ok(due.includes(never.id), "never reconciled");
    assert.ok(!due.includes(fresh.id), "fresh");
    assert.ok(!due.includes(gone.id), "deleted");
    assert.ok(due.indexOf(never.id) < due.indexOf(old.id), "never-reconciled first, then oldest");
  });

  test("off by default; needs both flags and a passing snapshot probe", async () => {
    delete process.env.SPLIT_RECONCILE_WORKER_ENABLED;
    assert.deepEqual(await scheduler.start(), { started: false, reason: "worker_disabled" });
    process.env.SPLIT_RECONCILE_WORKER_ENABLED = "true";
    process.env.SPLIT_SETTLE_ENABLED = "false";
    try {
      assert.deepEqual(await scheduler.start(), { started: false, reason: "split_disabled" });
    } finally {
      process.env.SPLIT_SETTLE_ENABLED = "true";
    }
    assert.deepEqual(await scheduler.start({ probe: async () => ({ ok: false, reason: "snapshot_unsupported" }) }), { started: false, reason: "snapshot_probe_failed" });
    assert.equal(scheduler.isStarted(), false);
    // the real probe passes on the test replica set
    assert.deepEqual(await svc.probeSnapshot(), { ok: true });
    assert.deepEqual(await scheduler.start(), { started: true });
    assert.equal(scheduler.isStarted(), true);
    scheduler.stop();
    assert.equal(scheduler.isStarted(), false);
    delete process.env.SPLIT_RECONCILE_WORKER_ENABLED;
  });

  test("runOnce reconciles every due group and the results are recorded once", async () => {
    const g = await twoEntries();
    const results = await scheduler.runOnce({ limit: 10_000, owner: "w-once" });
    const mine = results.find((r) => r.groupId === g.id);
    assert.equal(mine.outcome, "clean");
    assert.ok(!(await scheduler.selectDueGroups(10_000)).includes(g.id));
    // the write path still works and the group becomes due again
    ok(await h.create("a", g.id, body(g.m), newKey()), 201);
    assert.ok((await scheduler.selectDueGroups(10_000)).includes(g.id));
  });
});
