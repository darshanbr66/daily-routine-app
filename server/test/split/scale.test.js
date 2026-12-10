/**
 * Split & Settle Phase 4, Step 4.7 — scale (phase-4 plan §10 "Scale").
 *
 *   1. 50 members, 5,000 expenses created through the API (real engine,
 *      ledger, gate and checks): GET balances p95 < 300 ms locally, figures
 *      verified, equal to the ledger, and the group reconciles clean.
 *   2. A group with 100,000 consistent ledger entries (seeded with the raw
 *      driver like scripts/bench-split-ledger.js: correction entries listed
 *      by one recovery action): full reconcileGroup is clean and finishes
 *      inside the snapshot window.
 *
 * Local developer hardware with an in-memory replica set: these are
 * regression guards, not production measurements (the gate benchmark is
 * `npm run bench:split-ledger`).
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const mongoose = require("mongoose");

const { createHarness } = require("./helpers/harness");

const h = createHarness();
const { base } = h;
let svc;

before(async () => {
  await h.start();
  svc = require("../../src/services/split/reconciliation.service.js");
  await h.makeUser("a", "Owner", "Scale");
});
after(() => h.stop());

const col = (name) => mongoose.connection.collection(name);
const p95 = (samples) => [...samples].sort((x, y) => x - y)[Math.ceil(samples.length * 0.95) - 1];

describe("scale (Step 4.7)", () => {
  test("50 members, 5,000 expenses: balances p95 < 300 ms, verified, clean", { timeout: 900000 }, async () => {
    const groupId = (await h.group("a", [])).id;
    // 49 placeholder members (no accounts needed), added raw to keep setup fast; owner is member 0
    const now = new Date();
    const extra = Array.from({ length: 49 }, (_, i) => ({ _id: new mongoose.Types.ObjectId(), user: null, displayName: `Member ${i + 2}`, email: null, role: "member", status: "active", joinedAt: now, balanceMinor: 0 }));
    await col("split_groups").updateOne({ _id: new mongoose.Types.ObjectId(groupId) }, { $push: { members: { $each: extra } } });
    const group = await col("split_groups").findOne({ _id: new mongoose.Types.ObjectId(groupId) });
    const ids = group.members.map((m) => String(m._id));
    assert.equal(ids.length, 50);

    const t0 = performance.now();
    const methods = ["equal", "shares", "exact"];
    for (let i = 0; i < 5000; i += 1) {
      const amountMinor = 1000 + (i % 5000);
      const people = [ids[i % 50], ids[(i * 7 + 3) % 50], ids[(i * 13 + 11) % 50]].filter((v, k, a) => a.indexOf(v) === k);
      const method = methods[i % 3];
      const splitInput =
        method === "equal"
          ? { participants: people }
          : method === "shares"
            ? { shares: people.map((memberId, k) => ({ memberId, shareUnits: k + 1 })) }
            : { exact: [{ memberId: people[0], amountMinor: amountMinor - people.length + 1 }, ...people.slice(1).map((memberId) => ({ memberId, amountMinor: 1 }))] };
      const body = { description: `Scale ${i}`, category: "other", expenseDate: now.toISOString().slice(0, 10), currency: "INR", amountMinor, payers: [{ memberId: ids[(i * 3 + 1) % 50], paidMinor: amountMinor }], splitMethod: method, splitInput, confirmDuplicate: true };
      const created = await h.create("a", groupId, body);
      assert.equal(created.status, 201, `expense ${i}: ${JSON.stringify(created.body)}`);
    }
    const setupMs = performance.now() - t0;

    const samples = [];
    for (let r = 0; r < 33; r += 1) {
      const start = performance.now();
      const { data } = h.expectStatus(await h.api().get(`${base}/groups/${groupId}/balances`).set(h.as("a")), 200);
      const elapsed = performance.now() - start;
      if (r >= 3) samples.push(elapsed); // warm-up
      assert.equal(data.balanceStatus, "verified");
      assert.equal(data.balances.length, 50);
      assert.equal(data.balances.reduce((s, row) => s + BigInt(row.balanceMinor), 0n), 0n);
    }
    const result = p95(samples);
    console.log(`[scale] 5,000 expenses / 50 members: setup ${(setupMs / 1000).toFixed(1)} s; balances median ${samples.sort((x, y) => x - y)[15].toFixed(1)} ms, p95 ${result.toFixed(1)} ms`);
    assert.ok(result < 300, `balances p95 ${result.toFixed(1)} ms ≥ 300 ms`);

    const run = await svc.reconcileGroup(groupId);
    assert.equal(run.status, "clean", JSON.stringify(run.result && run.result.findings.slice(0, 3)));
    assert.equal(run.result.sequence, 5000);
  });

  test("100,000 ledger entries: full reconciliation is clean within the snapshot window", { timeout: 900000 }, async () => {
    const SplitGroup = require("../../src/models/split/SplitGroup.js");
    const now = new Date();
    const g = await SplitGroup.create({
      name: "Scale 100k",
      type: "other",
      currency: "INR",
      createdBy: new mongoose.Types.ObjectId(),
      members: Array.from({ length: 10 }, (_, i) => ({ user: null, displayName: `M${i}`, role: i === 0 ? "owner" : "member", status: "active", joinedAt: now })),
    });
    const members = g.members.map((m) => m._id);
    const actionId = new mongoose.Types.ObjectId();
    const cache = new Map();
    const ledgerEntryIds = [];
    const N = 100000;
    for (let start = 1; start <= N; start += 5000) {
      const docs = [];
      for (let seq = start; seq < start + 5000 && seq <= N; seq += 1) {
        const to = members[seq % 10];
        const f1 = members[(seq + 3) % 10];
        const f2 = members[(seq + 7) % 10];
        const a1 = 100 + (seq % 97);
        const a2 = 50 + (seq % 89);
        const _id = new mongoose.Types.ObjectId();
        ledgerEntryIds.push(_id);
        docs.push({
          _id,
          group: g._id,
          sequence: seq,
          kind: "correction",
          source: { type: "recovery", id: actionId, version: seq },
          reverses: null,
          postings: [
            { member: to, deltaMinor: a1 + a2 },
            { member: f1, deltaMinor: -a1 },
            { member: f2, deltaMinor: -a2 },
          ],
          edges: [
            { from: f1, to, amountMinor: a1 },
            { from: f2, to, amountMinor: a2 },
          ],
          currency: "INR",
          actorUser: null,
          createdAt: now,
        });
        for (const [m, d] of [[to, a1 + a2], [f1, -a1], [f2, -a2]]) cache.set(String(m), (cache.get(String(m)) || 0) + d);
      }
      await col("split_ledger_entries").insertMany(docs, { ordered: false });
    }
    const $set = { ledgerSeq: N };
    members.forEach((m, i) => ($set[`members.${i}.balanceMinor`] = cache.get(String(m)) || 0));
    await col("split_groups").updateOne({ _id: g._id }, { $set });
    await col("split_recovery_actions").insertOne({ _id: actionId, group: g._id, ledgerEntryIds, createdAt: now });

    const start = performance.now();
    const run = await svc.reconcileGroup(g._id, { maxDurationMs: svc.SNAPSHOT_WINDOW_MS });
    const elapsed = performance.now() - start;
    console.log(`[scale] full reconciliation of ${N.toLocaleString("en-US")} entries: ${(elapsed / 1000).toFixed(1)} s (snapshot window ${svc.SNAPSHOT_WINDOW_MS / 1000} s)`);
    assert.equal(run.status, "clean", JSON.stringify(run.result ? run.result.findings.slice(0, 3) : run.reason));
    assert.equal(run.result.sequence, N);
    assert.ok(elapsed < svc.SNAPSHOT_WINDOW_MS);
  });
});
