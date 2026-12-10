/**
 * Split & Settle Phase 4, Step 4.6 — recovery tooling end to end (plan
 * §8.4; financial rules §11.8; ADR-019, ADR-023).
 *
 * Each action: corruption → lock → plan → (production: submit, approve) →
 * execute → post-reconciliation equals the prediction → unlock → clean;
 * interruptions resume; completed steps never run twice; records are
 * append-only and verify later; production refuses with the empty trust
 * anchor and enforces every check with a test anchor; no HTTP route can
 * lock, unlock, reconcile or correct.
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile: oracle } = require("./helpers/reconcile");

const h = createHarness();
const { base } = h;
let svc;
let packetLib;
let steps;
let c;
let reg;
let appr;
let Action;

before(async () => {
  await h.start();
  svc = require("../../src/services/split/reconciliation.service.js");
  packetLib = require("../../scripts/split-recovery/packet.js");
  steps = require("../../scripts/split-recovery/steps.js");
  c = require("../../scripts/split-recovery/crypto.js");
  reg = require("../../scripts/split-recovery/registry.js");
  appr = require("../../scripts/split-recovery/approval.js");
  Action = require("../../src/models/split/SplitRecoveryAction.js");
  await Action.init();
  for (const [key, first] of [
    ["a", "Asha"],
    ["b", "Bala"],
    ["c", "Chitra"],
    ["d", "Dev"],
    ["r", "Reviewer"],
  ]) {
    await h.makeUser(key, first, "Test");
  }
});
after(() => h.stop());

const ok = (res, status = 200, code) => h.expectStatus(res, status, code);
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const col = (name) => mongoose.connection.collection(name);
const rawGroup = (id) => col("split_groups").findOne({ _id: oid(id) });
const dbName = () => mongoose.connection.db.databaseName;
const OP = "op:ops-1";
const refused = async (promise, code) => {
  await assert.rejects(promise, (error) => error.code === code || assert.fail(`expected ${code}, got ${error.code}: ${error.message}`));
};
let counter = 0;
const body = (m, over = {}) => {
  counter += 1;
  const amount = 3000 + counter;
  return h.expenseBody(m, { description: `Recovery item ${counter}`, amountMinor: amount, payers: [{ memberId: m.a, paidMinor: amount }], ...over });
};
const twoExpenses = async () => {
  const g = await h.group();
  await h.created("a", g.id, body(g.m));
  await h.created("b", g.id, body(g.m, { payers: [{ memberId: g.m.b, paidMinor: 3500 }], amountMinor: 3500 }));
  return g;
};
/** Reconcile + record (as the worker would, unfenced): locks a corrupted group. */
const lockByReconcile = async (g) => {
  const run = await svc.reconcileGroup(g.id);
  assert.equal(run.status, "failed");
  const recorded = await svc.recordResult(run);
  assert.equal(recorded.outcome, "locked");
  return recorded.incidentId;
};
const plan = (g, incidentId, operations, over = {}) =>
  packetLib.planRecovery(g.id, { incidentId, operations, operatorId: OP, reason: "Test recovery", environment: "non-production", database: dbName(), ...over });
const exec = (packet, over = {}) => steps.executeRecovery({ packet, confirmDb: dbName(), operatorId: OP, mode: "non-production", ...over });
const assertHealthy = async (g, over = {}) => {
  const group = await rawGroup(g.id);
  assert.equal(group.financialLock.state, "unlocked");
  const run = await svc.reconcileGroup(g.id);
  assert.equal(run.status, "clean", JSON.stringify(run.result && run.result.findings));
  await oracle(g.id);
  // money writes work again
  await h.created("a", g.id, body(g.m, over));
};

describe("non-production recovery, each action", () => {
  test("rebuild-cache: drift → lock → plan → execute → clean → unlocked; records verify", async () => {
    const g = await twoExpenses();
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.c) }, { $inc: { "members.$.balanceMinor": 100 } });
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.d) }, { $inc: { "members.$.balanceMinor": -100 } }); // offsetting
    const incidentId = await lockByReconcile(g);
    ok(await h.create("a", g.id, body(g.m)), 423, "GROUP_LOCKED");

    const { packet, packetHash } = await plan(g, incidentId, [{ type: "rebuild-cache" }]);
    assert.deepEqual(packet.steps.map((s) => s.action), ["apply", "unlock"]);
    assert.equal(packet.steps[0].entries.length, 0);
    assert.ok(packet.currentReport.report.findings.some((f) => f.code === "R13"));
    const result = await exec(packet);
    assert.deepEqual(result, { completed: [1, 2], unlocked: true });

    const records = await Action.find({ incidentId }).sort({ step: 1 }).lean();
    assert.deepEqual(records.map((r) => [r.step, r.action, r.environment, r.approval, r.packetHash]), [
      [1, "apply", "non-production", null, packetHash],
      [2, "unlock", "non-production", null, packetHash],
    ]);
    const preUnlock = await col("split_reconciliation_reports").findOne({ group: oid(g.id), purpose: "pre_unlock" });
    assert.equal(preUnlock.reportHash, packet.expectedPostReconciliationHash);
    const group = await rawGroup(g.id);
    assert.equal(group.lastReconciled.reportHash, packet.expectedPostReconciliationHash);
    const acts = await col("split_activities").find({ group: oid(g.id), action: { $in: ["balances_corrected", "group_unlocked"] } }).toArray();
    assert.deepEqual(acts.map((a) => a.action).sort(), ["balances_corrected", "group_unlocked"]);
    for (const a of acts) {
      assert.match(a.summary.publicRef, /^R-/);
      assert.ok(!JSON.stringify(a).includes("INC-"), "activity never carries the internal incident id");
    }
    assert.deepEqual(await steps.verifyIncident(incidentId), { ok: true, problems: [] });
    await assertHealthy(g);
  });

  test("reverse-duplicate: an extra live expense entry is reversed exactly", async () => {
    const g = await twoExpenses();
    const group = await rawGroup(g.id);
    const live = await col("split_ledger_entries").findOne({ group: oid(g.id), kind: "expense" }, { sort: { sequence: 1 } });
    const dup = { ...live, _id: new mongoose.Types.ObjectId(), sequence: group.ledgerSeq + 1, source: { ...live.source, version: live.source.version + 7 } };
    await col("split_ledger_entries").insertOne(dup);
    await col("split_groups").updateOne({ _id: oid(g.id) }, { $set: { ledgerSeq: group.ledgerSeq + 1 } });
    for (const p of dup.postings) await col("split_groups").updateOne({ _id: oid(g.id), "members._id": p.member }, { $inc: { "members.$.balanceMinor": p.deltaMinor } });
    const incidentId = await lockByReconcile(g);

    const { packet } = await plan(g, incidentId, [{ type: "reverse-duplicate", entryId: String(dup._id) }]);
    assert.equal(packet.steps[0].entries[0].kind, "expense_reversal");
    assert.equal(packet.steps[0].entries[0].reverses, String(dup._id));
    await refused(plan(g, incidentId, [{ type: "reverse-duplicate", entryId: String(live._id) }]), "BAD_REQUEST"); // the current entry is not a duplicate
    assert.deepEqual(await exec(packet), { completed: [1, 2], unlocked: true });
    await assertHealthy(g);
  });

  test("repost-missing: an active expense without a ledger entry gets one", async () => {
    const g = await twoExpenses();
    const existing = await col("split_expenses").findOne({ group: oid(g.id) });
    const orphan = { ...existing, _id: new mongoose.Types.ObjectId(), description: "Never posted", normalizedDescription: `never posted ${counter}`, currentLedgerEntry: null, idempotencyKey: `orphan-${counter}` };
    await col("split_expenses").insertOne(orphan);
    await col("split_groups").updateOne({ _id: oid(g.id) }, { $inc: { expenseCount: 1 } });
    const incidentId = await lockByReconcile(g);

    const { packet } = await plan(g, incidentId, [{ type: "repost-missing", expenseId: String(orphan._id) }]);
    assert.equal(packet.steps[0].expenseUpdates.length, 1);
    assert.deepEqual(await exec(packet), { completed: [1, 2], unlocked: true });
    const fixed = await col("split_expenses").findOne({ _id: orphan._id });
    assert.equal(String(fixed.currentLedgerEntry), packet.steps[0].expenseUpdates[0].currentLedgerEntry);
    await assertHealthy(g);
  });

  test("post-correction: a former member's stranded balance is moved (R14)", async () => {
    const g = await twoExpenses();
    // c is involved (non-zero) but marked as left by a raw write → R14
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.c) }, { $set: { "members.$.status": "left" } });
    const incidentId = await lockByReconcile(g);
    const balance = (await rawGroup(g.id)).members.find((m) => String(m._id) === g.m.c).balanceMinor;
    assert.notEqual(balance, 0);
    // a correction that doesn't fix it → refused, no packet
    await refused(plan(g, incidentId, [{ type: "post-correction", postings: [{ memberId: g.m.a, deltaMinor: 1 }, { memberId: g.m.b, deltaMinor: -1 }] }]), "PLAN_NOT_CLEAN");
    await refused(plan(g, incidentId, [{ type: "post-correction", postings: [{ memberId: g.m.a, deltaMinor: 1 }, { memberId: g.m.b, deltaMinor: 1 }] }]), "BAD_REQUEST");
    const { packet } = await plan(g, incidentId, [{ type: "post-correction", postings: [{ memberId: g.m.c, deltaMinor: -balance }, { memberId: g.m.a, deltaMinor: balance }] }]);
    assert.equal(packet.steps[0].entries[0].kind, "correction");
    assert.equal(packet.steps[0].entries[0].source.id, packet.steps[0].actionId);
    assert.deepEqual(await exec(packet), { completed: [1, 2], unlocked: true });
    assert.equal((await rawGroup(g.id)).members.find((m) => String(m._id) === g.m.c).balanceMinor, 0);
    await assertHealthy(g, { splitInput: { participants: [g.m.a, g.m.b] } }); // c has left
  });

  test("unlock-only: an operator lock on a clean group", async () => {
    const g = await twoExpenses();
    const locked = await steps.lockByOperator({ groupId: g.id, operatorId: OP });
    assert.equal(locked.action, "locked");
    const again = await steps.lockByOperator({ groupId: g.id, operatorId: OP });
    assert.equal(again.action, "attached", "a second lock attaches a new incident");
    const { packet } = await plan(g, locked.incidentId, []);
    assert.deepEqual(packet.steps.map((s) => s.action), ["unlock"]);
    assert.deepEqual(await exec(packet), { completed: [1], unlocked: true });
    await assertHealthy(g);
  });
});

describe("refusals, interruptions, append-only", () => {
  const drifted = async () => {
    const g = await twoExpenses();
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.c) }, { $inc: { "members.$.balanceMinor": 9 } });
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.d) }, { $inc: { "members.$.balanceMinor": -9 } });
    return { g, incidentId: await lockByReconcile(g) };
  };

  test("plan needs a locked group and an open incident", async () => {
    const g = await twoExpenses();
    await refused(plan(g, "INC-20261210-00000000", [{ type: "rebuild-cache" }]), "NOT_LOCKED");
    const { g: d, incidentId } = await drifted();
    await refused(plan(d, "INC-20261210-00000000", [{ type: "rebuild-cache" }]), "WRONG_INCIDENT");
    await refused(plan(d, incidentId, []), "PLAN_NOT_CLEAN"); // unlock-only on a failing group
    await refused(plan(d, incidentId, [{ type: "rebuild-cache" }, { type: "rebuild-cache" }]), "BAD_REQUEST");
  });

  test("execute: wrong database, other operator, tampered packet, changed state", async () => {
    const { g, incidentId } = await drifted();
    const { packet } = await plan(g, incidentId, [{ type: "rebuild-cache" }]);
    await refused(exec(packet, { confirmDb: "other" }), "CONFIRM_DB");
    await refused(exec(packet, { operatorId: "op:other" }), "APPROVAL_MISMATCH");
    const tampered = JSON.parse(JSON.stringify(packet));
    tampered.steps[0].cacheRebuild[0].balanceMinor += 1;
    await refused(exec(tampered), "PACKET_MISMATCH");
    // a non-financial write after planning (rename bumps writeSeq) → the packet no longer applies
    ok(await h.api().patch(`${base}/groups/${g.id}`).set(h.as("a")).send({ name: "Renamed" }));
    await refused(exec(packet), "PACKET_MISMATCH");
    assert.equal(await Action.countDocuments({ incidentId }), 0, "nothing recorded");
    // a fresh packet works
    const { packet: fresh } = await plan(g, incidentId, [{ type: "rebuild-cache" }]);
    assert.equal((await exec(fresh)).unlocked, true);
  });

  test("interrupted after apply, and after the pre-unlock record → a re-run resumes", async () => {
    const one = await drifted();
    const p1 = (await plan(one.g, one.incidentId, [{ type: "rebuild-cache" }])).packet;
    assert.deepEqual(await exec(p1, { stopAfter: "apply" }), { completed: [1], unlocked: false });
    assert.equal((await rawGroup(one.g.id)).financialLock.state, "locked");
    assert.deepEqual(await exec(p1), { completed: [2], unlocked: true });
    assert.deepEqual(await exec(p1), { completed: [], unlocked: true }, "a completed packet does nothing");

    const two = await drifted();
    const p2 = (await plan(two.g, two.incidentId, [{ type: "rebuild-cache" }])).packet;
    assert.deepEqual(await exec(p2, { stopAfter: "pre_unlock" }), { completed: [1], unlocked: false });
    assert.deepEqual(await exec(p2), { completed: [2], unlocked: true });
    assert.equal(await col("split_reconciliation_reports").countDocuments({ group: oid(two.g.id), purpose: "pre_unlock" }), 1, "the pre-unlock report is reused, not duplicated");
  });

  test("a completed step can't run twice; another packet can't reuse the incident", async () => {
    const { g, incidentId } = await drifted();
    const { packet } = await plan(g, incidentId, [{ type: "rebuild-cache" }]);
    await exec(packet, { stopAfter: "apply" });
    const record = await Action.findOne({ incidentId, step: 1 }).lean();
    await assert.rejects(Action.create({ ...record, _id: new mongoose.Types.ObjectId() }), /E11000/);
    const other = JSON.parse(JSON.stringify(packet));
    other.reason = "Another packet";
    await refused(exec(other), "INCIDENT_USED");
    await exec(packet);
  });

  test("recovery records are append-only", async () => {
    const { g, incidentId } = await drifted();
    await exec((await plan(g, incidentId, [{ type: "rebuild-cache" }])).packet);
    await assert.rejects(Action.updateOne({ incidentId }, { $set: { reason: "x" } }));
    await assert.rejects(Action.deleteOne({ incidentId }));
    await assert.rejects(Action.findOneAndDelete({ incidentId }));
    assert.equal(await Action.countDocuments({ incidentId }), 2);
  });

  test("verify finds a tampered record", async () => {
    const { g, incidentId } = await drifted();
    await exec((await plan(g, incidentId, [{ type: "rebuild-cache" }])).packet);
    await col("split_recovery_actions").updateOne({ incidentId, step: 2 }, { $set: { reportIds: [] } }); // raw driver bypasses the guard
    const result = await steps.verifyIncident(incidentId);
    assert.equal(result.ok, false);
  });
});

describe("production (S3)", () => {
  const custodian = () => c.generateKeyPair();
  let keys;
  let trust;
  const registryFor = ({ version = 1, reviewerAccounts = { userIds: [], emails: [] } } = {}) =>
    reg.signRegistry(
      {
        type: "split-recovery-registry",
        v: 1,
        registryVersion: version,
        issuedAt: "2026-12-01T00:00:00Z",
        custodian: { id: "cust:owner", keyId: keys.custodian.keyId },
        operators: [{ operatorId: OP, publicKey: keys.operator.publicKey, validFrom: "2026-01-01T00:00:00Z", validUntil: null }],
        reviewers: [
          { reviewerId: "rev:ext", publicKey: keys.reviewer.publicKey, validFrom: "2026-01-01T00:00:00Z", validUntil: null, designationRef: "reviewers/ext.md@abc", appAccounts: reviewerAccounts, noOtherAccountsAttested: true },
        ],
      },
      c.privateKeyFromPem(keys.custodian.privateKeyPem)
    );
  const signedFor = async (packet, packetHash, { registryVersion = 1 } = {}) => {
    const submission = appr.signSubmission({ packet, packetHash, privateKey: c.privateKeyFromPem(keys.operator.privateKeyPem) });
    const now = await steps.dbNowMs();
    const approval = appr.signApproval(appr.approvalPayload({ packet, packetHash, reviewerId: "rev:ext", nowMs: now }), c.privateKeyFromPem(keys.reviewer.privateKeyPem));
    return { submission, approval, registryVersion };
  };
  const prodPlan = (g, incidentId, ops, version = 1) => plan(g, incidentId, ops, { environment: "production", registryVersion: version });
  const drift = async () => {
    const g = await twoExpenses();
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.c) }, { $inc: { "members.$.balanceMinor": 4 } });
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.d) }, { $inc: { "members.$.balanceMinor": -4 } });
    return { g, incidentId: await lockByReconcile(g) };
  };

  before(() => {
    keys = { custodian: custodian(), operator: c.generateKeyPair(), reviewer: c.generateKeyPair() };
    trust = { custodianKeyId: keys.custodian.keyId, custodianPublicKey: keys.custodian.publicKey };
  });

  test("the shipped (empty) trust anchor refuses production execution", async () => {
    const { g, incidentId } = await drift();
    const { packet } = await prodPlan(g, incidentId, [{ type: "rebuild-cache" }]);
    await refused(steps.executeRecovery({ packet, confirmDb: dbName(), operatorId: OP, mode: "production" }), "TRUST_ANCHOR_EMPTY");
    assert.equal((await rawGroup(g.id)).financialLock.state, "locked");
    assert.equal(steps.recoveryMode({ splitEnv: "production", uri: "mongodb://127.0.0.1:1/x" }), "production");
    assert.equal(steps.recoveryMode({ splitEnv: "development", uri: "mongodb+srv://cluster.example.net/x" }), "production");
    assert.equal(steps.recoveryMode({ splitEnv: "development", uri: "mongodb://db.example.net:27017/x" }), "production");
    assert.equal(steps.recoveryMode({ splitEnv: "development", uri: "mongodb://127.0.0.1:27017,localhost:27018/x" }), "non-production");
  });

  test("with a test anchor, signed registry, submission and approval: executes; a used approval and a rollback are refused", async () => {
    const { g, incidentId } = await drift();
    const { packet, packetHash } = await prodPlan(g, incidentId, [{ type: "rebuild-cache" }], 2);
    const registry = registryFor({ version: 2 });
    const { submission, approval } = await signedFor(packet, packetHash);
    // missing pieces → refused
    await refused(steps.executeRecovery({ packet, confirmDb: dbName(), operatorId: OP, mode: "production", trust, registry, submission }), "BAD_ENVELOPE");
    // approval signed by the operator's key → refused
    const forged = appr.signApproval(appr.approvalPayload({ packet, packetHash, reviewerId: "rev:ext", nowMs: await steps.dbNowMs() }), c.privateKeyFromPem(keys.operator.privateKeyPem));
    await refused(steps.executeRecovery({ packet, confirmDb: dbName(), operatorId: OP, mode: "production", trust, registry, submission, approval: forged }), "WRONG_KEY");

    const result = await steps.executeRecovery({ packet, confirmDb: dbName(), operatorId: OP, mode: "production", trust, registry, submission, approval });
    assert.deepEqual(result, { completed: [1, 2], unlocked: true });
    const records = await Action.find({ incidentId }).lean();
    assert.ok(records.every((r) => r.environment === "production" && r.approval && r.registryVersion === 2));
    assert.deepEqual(await steps.verifyIncident(incidentId, { trust }), { ok: true, problems: [] });

    // registry rollback: an older registry after version 2 was used
    const next = await drift();
    const p2 = await prodPlan(next.g, next.incidentId, [{ type: "rebuild-cache" }], 1);
    const s2 = await signedFor(p2.packet, p2.packetHash);
    await refused(steps.executeRecovery({ packet: p2.packet, confirmDb: dbName(), operatorId: OP, mode: "production", trust, registry: registryFor({ version: 1 }), submission: s2.submission, approval: s2.approval }), "REGISTRY_ROLLBACK");
  });

  test("the reviewer must not be a member: by user id, by email, by placeholder email, as a former member", async () => {
    for (const variant of ["userId", "email", "placeholder", "former"]) {
      const { g, incidentId } = await drift();
      let accounts;
      if (variant === "userId") accounts = { userIds: [h.users.b.id], emails: [] };
      if (variant === "email") accounts = { userIds: [], emails: ["c@example.test"] };
      if (variant === "placeholder") {
        await col("split_groups").updateOne({ _id: oid(g.id) }, { $push: { members: { _id: new mongoose.Types.ObjectId(), user: null, displayName: "Placeholder", email: "rev@example.test", role: "member", status: "active", joinedAt: new Date(), balanceMinor: 0 } } });
        accounts = { userIds: [], emails: ["rev@example.test"] };
      }
      if (variant === "former") {
        await col("split_groups").updateOne({ _id: oid(g.id) }, { $push: { members: { _id: new mongoose.Types.ObjectId(), user: oid(h.users.r.id), displayName: "Reviewer", role: "member", status: "left", joinedAt: new Date(), balanceMinor: 0 } } });
        accounts = { userIds: [h.users.r.id], emails: [] };
      }
      const { packet, packetHash } = await prodPlan(g, incidentId, [{ type: "rebuild-cache" }], 3);
      const { submission, approval } = await signedFor(packet, packetHash);
      await refused(
        steps.executeRecovery({ packet, confirmDb: dbName(), operatorId: OP, mode: "production", trust, registry: registryFor({ version: 3, reviewerAccounts: accounts }), submission, approval }),
        "REVIEWER_IS_MEMBER"
      );
      assert.equal(await Action.countDocuments({ incidentId }), 0, variant);
    }
  });
});

describe("no application route for recovery (decision 3)", () => {
  test("lock, unlock, reconcile and correct are not reachable over HTTP; an app admin gets 404", async () => {
    const g = await twoExpenses();
    await h.makeUser("admin", "App", "Admin");
    await h.User.updateOne({ _id: h.users.admin.id }, { $set: { role: "admin" } });
    h.users.admin.token = h.generateAccessToken({ id: h.users.admin.id, email: "admin@example.test", role: "admin" });
    for (const p of ["lock", "unlock", "reconcile", "recover", "recovery", "correct", "corrections", "rebuild-cache"]) {
      for (const who of ["a", "admin"]) {
        const res = await h.api().post(`${base}/groups/${g.id}/${p}`).set(h.as(who)).set("Idempotency-Key", newKey()).send({});
        assert.equal(res.status, 404, `${who} POST ${p}`);
      }
    }
    ok(await h.api().get(`${base}/groups/${g.id}`).set(h.as("admin")), 404);
    // static check: no route file mentions recovery actions
    const dir = path.join(__dirname, "../../src/routes");
    const files = [];
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name))));
    walk(dir);
    for (const file of files.filter((f) => /split/i.test(f))) {
      const text = fs.readFileSync(file, "utf8");
      assert.ok(!/unlock|recover|reconcil|correction|split-recovery/i.test(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")), `${path.basename(file)} must not expose recovery`);
    }
  });
});
