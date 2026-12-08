/**
 * Split & Settle Phase 3 — two application processes, one replica set
 * (ADR-014, testing strategy §2.10). Each instance is a separate Node
 * process with its own connection pool; nothing is shared in memory, so
 * every guarantee here comes from MongoDB (group gate, transactions,
 * unique indexes, idempotency records).
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { fork } = require("node:child_process");
const request = require("supertest");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile } = require("./helpers/reconcile");
const img = require("./helpers/images");

const h = createHarness();
const { base } = h;
const instances = [];

const startInstance = (uri) =>
  new Promise((resolve, reject) => {
    const child = fork(path.join(__dirname, "helpers", "instance.js"), [uri], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const timer = setTimeout(() => reject(new Error("instance did not start")), 30000);
    child.once("message", (message) => {
      clearTimeout(timer);
      resolve({ child, port: message.ready, pid: message.pid, url: `http://127.0.0.1:${message.ready}` });
    });
    child.once("exit", (code) => code && reject(new Error(`instance exited with ${code}`)));
  });

before(async () => {
  await img.prepare();
  await h.start();
  for (const [key, first] of [
    ["a", "Asha"],
    ["b", "Bala"],
    ["c", "Chitra"],
    ["d", "Dev"],
  ]) {
    await h.makeUser(key, first, "Test");
  }
  instances.push(await startInstance(h.uri), await startInstance(h.uri));
  assert.notEqual(instances[0].pid, instances[1].pid);
  assert.notEqual(instances[0].pid, process.pid);
});

after(async () => {
  for (const instance of instances) instance.child.send("stop");
  await Promise.all(instances.map((i) => new Promise((resolve) => (i.child.exitCode !== null ? resolve() : i.child.once("exit", resolve)))));
  await h.stop();
});

const ok = (res, status = 200, code) => h.expectStatus(res, status, code);
/** Request against instance 0 or 1, alternating by index. */
const on = (index) => request(instances[index % 2].url);

const create = (i, who, groupId, body, key = newKey()) =>
  on(i).post(`${base}/groups/${groupId}/expenses`).set(h.as(who)).set("Idempotency-Key", key).send(body);
/** 503 TRY_AGAIN → retry with the same key on the OTHER instance (documented client behaviour). */
const createRetrying = async (i, who, groupId, body, key = newKey()) => {
  let res;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    res = await create(i + attempt, who, groupId, body, key);
    if (!(res.status === 503 && res.body.code === "TRY_AGAIN")) return res;
  }
  return res;
};
const edit = (i, who, groupId, expenseId, body) =>
  on(i).put(`${base}/groups/${groupId}/expenses/${expenseId}`).set(h.as(who)).set("Idempotency-Key", newKey()).send(body);
const del = (i, who, groupId, expenseId, version) =>
  on(i).delete(`${base}/groups/${groupId}/expenses/${expenseId}?version=${version}`).set(h.as(who)).set("Idempotency-Key", newKey());
const leave = (i, who, groupId) =>
  on(i).post(`${base}/groups/${groupId}/leave`).set(h.as(who)).set("Idempotency-Key", newKey()).send({});
const upload = (i, who, groupId, expenseId, buffer, key = newKey()) =>
  on(i)
    .post(`${base}/groups/${groupId}/expenses/${expenseId}/receipts`)
    .set(h.as(who))
    .set("Idempotency-Key", key)
    .attach("file", buffer, { filename: "r.jpg", contentType: "image/jpeg" });

describe("two instances, one replica set", () => {
  test("both instances serve the same data", async () => {
    const g = await h.group();
    const e = ok(await create(0, "a", g.id, h.expenseBody(g.m)), 201).data.expense;
    const res = ok(await on(1).get(`${base}/groups/${g.id}/expenses/${e.id}`).set(h.as("b")));
    assert.equal(res.data.id, e.id);
  });

  test("parallel creates across instances → gapless ledger, cache = ledger", async () => {
    const g = await h.group();
    const results = await Promise.all(
      Array.from({ length: 16 }, (_, i) =>
        createRetrying(i, i % 3 === 0 ? "a" : "b", g.id, h.expenseBody(g.m, { description: `Cross ${i}`, amountMinor: 3000 + i, payers: [{ memberId: g.m.c, paidMinor: 3000 + i }] }))
      )
    );
    for (const res of results) ok(res, 201);
    const { group } = await reconcile(g.id);
    assert.equal(group.ledgerSeq, 16);
    assert.equal(group.expenseCount, 16);
  });

  test("the same Idempotency-Key on both instances at once → exactly one expense", async () => {
    const g = await h.group();
    const key = newKey();
    const body = h.expenseBody(g.m, { description: "Same key" });
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => create(i, "a", g.id, body, key)));
    const created = results.filter((r) => r.status === 201);
    const replayed = results.filter((r) => r.status === 200);
    assert.equal(created.length, 1, JSON.stringify(results.map((r) => r.status)));
    assert.equal(replayed.length, 7);
    for (const r of replayed) assert.equal(r.body.data.expense.id, created[0].body.data.expense.id);
    assert.equal(await h.SplitExpense.countDocuments({ group: g.id }), 1);
    await reconcile(g.id);
  });

  test("parallel edits of one version across instances → exactly one wins", async () => {
    const g = await h.group();
    const e = ok(await create(0, "a", g.id, h.expenseBody(g.m)), 201).data.expense;
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        edit(i, i % 2 ? "a" : "b", g.id, e.id, h.editable(e, { amountMinor: 5000 + i, payers: [{ memberId: g.m.a, paidMinor: 5000 + i }] }))
      )
    );
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    for (const r of results.filter((x) => x.status !== 200)) assert.equal(r.body.code, "EXPENSE_CONFLICT");
    const { expenses } = await reconcile(g.id);
    assert.equal(expenses[0].version, 2);
  });

  test("delete on one instance racing edits on the other → consistent", async () => {
    const g = await h.group();
    for (let round = 0; round < 5; round += 1) {
      const e = ok(await create(0, "a", g.id, h.expenseBody(g.m, { description: `Race ${round}` })), 201).data.expense;
      const [d, u] = await Promise.all([del(0, "a", g.id, e.id, 1), edit(1, "a", g.id, e.id, h.editable(e, { description: "Edited" }))]);
      assert.equal([d.status, u.status].filter((s) => s === 200).length, 1, `${d.status} ${u.status}`);
      await reconcile(g.id);
    }
  });

  test("leave on one instance racing an expense that involves the leaver on the other → never both", async () => {
    for (let round = 0; round < 6; round += 1) {
      const g = await h.group();
      const body = h.expenseBody(g.m, { description: `Involves d ${round}`, splitInput: { participants: [g.m.a, g.m.d] } });
      const [created, left] = await Promise.all([create(round, "a", g.id, body), leave(round + 1, "d", g.id)]);
      const createdOk = created.status === 201;
      const leftOk = left.status === 200;
      assert.ok(createdOk !== leftOk, `exactly one may succeed (create ${created.status} ${created.body.code}, leave ${left.status} ${left.body.code})`);
      if (leftOk) assert.equal(created.body.code, "MEMBER_INACTIVE");
      else assert.equal(left.body.code, "MEMBER_HAS_BALANCE");
      const { group } = await reconcile(g.id);
      const d = group.members.find((m) => String(m._id) === g.m.d);
      if (leftOk) assert.equal(d.balanceMinor || 0, 0);
    }
  });

  test("receipts: same key on both instances → one file; per-user quota holds across instances", async () => {
    const g = await h.group();
    const e = ok(await create(0, "a", g.id, h.expenseBody(g.m)), 201).data.expense;
    const key = newKey();
    const same = await Promise.all(Array.from({ length: 6 }, (_, i) => upload(i, "c", g.id, e.id, img.jpeg(), key)));
    // c is a participant only, not creator/payer/admin → refused everywhere, nothing stored
    for (const r of same) assert.equal(r.status, 403);
    const files = mongoose.connection.collection("splitReceipts.files");
    assert.equal(await files.countDocuments({ "metadata.expense": new mongoose.Types.ObjectId(e.id) }), 0);

    const keyA = newKey();
    const sameA = await Promise.all(Array.from({ length: 6 }, (_, i) => upload(i, "a", g.id, e.id, img.jpeg(), keyA)));
    assert.equal(sameA.filter((r) => r.status === 201).length, 1);
    assert.equal(sameA.filter((r) => r.status === 200).length, 5);
    assert.equal(await files.countDocuments({ "metadata.expense": new mongoose.Types.ObjectId(e.id) }), 1);

    // quota: room for exactly one more receipt of this size, racing on both instances
    const size = sameA.find((r) => r.status === 201).body.data.expense.receipts[0].size;
    const e2 = ok(await create(1, "a", g.id, h.expenseBody(g.m, { description: "Second" })), 201).data.expense;
    const userId = new mongoose.Types.ObjectId(h.users.a.id);
    const QUOTA = require("../../src/services/split/receipt.service.js").QUOTA_BYTES;
    await h.SplitReceiptQuota.collection.updateOne({ _id: userId }, { $set: { bytes: QUOTA - size } });
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => upload(i, "a", g.id, i % 2 ? e.id : e2.id, img.jpeg()))
    );
    assert.equal(results.filter((r) => r.status === 201).length, 1, JSON.stringify(results.map((r) => r.body.code)));
    assert.equal((await h.SplitReceiptQuota.findById(userId).lean()).bytes, QUOTA);
    assert.equal(await files.countDocuments({ "metadata.state": "pending" }), 0);
  });
});
