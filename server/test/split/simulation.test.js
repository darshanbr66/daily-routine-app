/**
 * Split & Settle Phase 4, Step 4.7 — randomized simulation (phase-4 plan
 * §10 "Randomized simulation"; testing strategy §2.5).
 *
 * 500 seeded operations through the API across 6 members: all five split
 * methods, multiple payers, edits, deletes, restores, members leaving at
 * zero (and refused while not at zero). Every 25 operations:
 *
 *   API balances (verified)            =
 *   independent BigInt model           (reference split, Σ paid − Σ share
 *                                       of the expenses the model believes
 *                                       are active)
 *   reconcileModel over a snapshot     (L vector, clean)
 *   the existing test reconciler       (which also runs reconcileGroup)
 *
 * and the API's suggested payments equal the reference simplification
 * (its own exact-first pass and loop, BigInt) and reproduce every balance.
 * Seeded and reproducible: a failure names the seed and the operation.
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile } = require("./helpers/reconcile");
const { createRandom } = require("./helpers/random");
const { referenceSplit, referenceSimplify } = require("./helpers/reference");

const h = createHarness();
const { base } = h;
let svc;
let core;

const KEYS = ["a", "b", "c", "d", "e", "f"];
const SEED = 20261210;

before(async () => {
  await h.start();
  svc = require("../../src/services/split/reconciliation.service.js");
  core = require("../../src/services/split/reconciliationCore.js");
  for (const key of KEYS) await h.makeUser(key, key.toUpperCase(), "Sim");
});
after(() => h.stop());

const leave = (who, groupId) => h.api().post(`${base}/groups/${groupId}/leave`).set(h.as(who)).set("Idempotency-Key", newKey()).send({});
const getBalances = (who, groupId) => h.api().get(`${base}/groups/${groupId}/balances`).set(h.as(who));

describe("randomized simulation (Step 4.7)", () => {
  test(`500 seeded operations (seed ${SEED}): API = BigInt model = reconcileModel = test reconciler`, { timeout: 600000 }, async () => {
    const g = await h.group("a", ["b", "c", "d", "e", "f"]);
    const rnd = createRandom(SEED);
    const memberOf = new Map(KEYS.map((k) => [g.m[k], k]));
    const active = new Set(KEYS.map((k) => g.m[k]));
    const model = new Map(); // expenseId → { status, version, nets: Map(memberId → BigInt) }
    const counts = { create: 0, edit: 0, delete: 0, restore: 0, leave: 0, refusedLeave: 0, refused: 0 };
    const pick = (list) => list[rnd.int(0, list.length - 1)];
    const subset = (pool) => {
      const chosen = pool.filter(() => rnd.int(0, 1) === 1);
      return chosen.length ? chosen : [pick(pool)];
    };

    const randomBody = (i) => {
      const pool = [...active];
      const amountMinor = rnd.int(1, 2000000);
      const people = subset(pool);
      const method = pick(["equal", "exact", "percentage", "shares", "itemized"]);
      let splitInput;
      if (method === "equal") splitInput = { participants: people };
      else if (method === "exact") {
        let left = amountMinor;
        const rows = people.map((memberId, index) => {
          const value = index === people.length - 1 ? left : rnd.int(0, left);
          left -= value;
          return { memberId, amountMinor: value };
        });
        splitInput = { exact: rows.filter((r) => r.amountMinor > 0) };
      } else if (method === "percentage") {
        let left = 10000;
        const rows = people.map((memberId, index) => {
          const bps = index === people.length - 1 ? left : rnd.int(0, left);
          left -= bps;
          return { memberId, bps };
        });
        splitInput = { percent: rows.filter((r) => r.bps > 0) };
      } else if (method === "shares") splitInput = { shares: people.map((memberId) => ({ memberId, shareUnits: rnd.int(1, 400) })) };
      else {
        const itemCount = rnd.int(1, 3);
        let left = amountMinor;
        const items = [];
        for (let k = 0; k < itemCount; k += 1) {
          const value = k === itemCount - 1 ? left : rnd.int(0, left);
          left -= value;
          if (value > 0) items.push({ label: `Item ${k + 1}`, amountMinor: value, consumers: subset(pool).map((memberId) => ({ memberId })) });
        }
        splitInput = { items: items.length ? items : [{ label: "Item", amountMinor, consumers: [{ memberId: pick(pool) }] }], adjustments: { taxMinor: 0, serviceMinor: 0, tipMinor: 0, discountMinor: 0 } };
      }
      // one, two or three payers
      const payerIds = subset(pool).slice(0, rnd.int(1, 3));
      let left = amountMinor;
      const payers = payerIds.map((memberId, index) => {
        const paid = index === payerIds.length - 1 ? left : rnd.int(0, left);
        left -= paid;
        return { memberId, paidMinor: paid };
      }).filter((p) => p.paidMinor > 0);
      return h.expenseBody(g.m, { description: `S${i}`, amountMinor, payers, splitMethod: method, splitInput, confirmDuplicate: true });
    };
    const netsOf = (body) => {
      const nets = new Map();
      const add = (id, v) => nets.set(id, (nets.get(id) || 0n) + BigInt(v));
      for (const p of body.payers) add(p.memberId, p.paidMinor);
      for (const [id, share] of referenceSplit(body.amountMinor, body.splitMethod, body.splitInput).shares) add(id, -share);
      return nets;
    };
    const modelBalances = () => {
      const totals = new Map(KEYS.map((k) => [g.m[k], 0n]));
      for (const e of model.values()) if (e.status === "active") for (const [id, v] of e.nets) totals.set(id, totals.get(id) + v);
      return totals;
    };

    const checkpoint = async (label) => {
      const expected = modelBalances();
      const { data } = h.expectStatus(await getBalances("a", g.id), 200);
      assert.equal(data.balanceStatus, "verified", label);
      const fromApi = new Map(data.balances.map((r) => [r.memberId, BigInt(r.balanceMinor)]));
      for (const [id, v] of expected) assert.equal(fromApi.get(id) || 0n, v, `${label}: API vs model for ${memberOf.get(id)}`);
      assert.equal([...fromApi.values()].reduce((x, y) => x + y, 0n), 0n, `${label}: Σ = 0`);
      // suggested payments = the independent reference, and reproduce every balance
      const reference = referenceSimplify(data.balances.map((r) => ({ memberId: r.memberId, balanceMinor: r.balanceMinor }))).result;
      assert.deepEqual(data.suggestedPayments.map((r) => ({ from: r.fromMemberId, to: r.toMemberId, amountMinor: r.amountMinor })), reference, label);
      const flows = new Map();
      for (const r of data.suggestedPayments) {
        // paying settles a debt: the payer's (negative) balance moves up, the receiver's down
        flows.set(r.fromMemberId, (flows.get(r.fromMemberId) || 0n) - BigInt(r.amountMinor));
        flows.set(r.toMemberId, (flows.get(r.toMemberId) || 0n) + BigInt(r.amountMinor));
      }
      for (const [id, v] of expected) assert.equal(flows.get(id) || 0n, v, `${label}: suggestions reproduce ${memberOf.get(id)}`);
      // reconcileModel over a consistent snapshot
      const snap = await svc.loadSnapshotData(g.id);
      assert.equal(snap.status, "ok", label);
      const result = core.reconcileModel(snap.data);
      assert.equal(result.report.result, "clean", `${label}: ${JSON.stringify(result.findings)}`);
      for (const row of result.report.vectors.L) assert.equal(BigInt(row.minor), expected.get(String(row.member)) || 0n, `${label}: reconcileModel L`);
      // the existing test reconciler (and reconcileGroup through it)
      await reconcile(g.id);
    };

    for (let i = 0; i < 500; i += 1) {
      const label = `seed ${SEED} op ${i}`;
      const ids = [...model.keys()];
      const roll = ids.length === 0 ? 0 : rnd.int(0, 19);
      const who = memberOf.get(pick([...active])); // equal expense rights (ADR-024)
      if (roll <= 7) {
        const body = randomBody(i);
        const res = await h.create(who, g.id, body);
        assert.ok([201, 422].includes(res.status), `${label} create: ${res.status} ${JSON.stringify(res.body)}`);
        if (res.status === 201) {
          const e = res.body.data.expense;
          model.set(e.id, { status: "active", version: e.version, nets: netsOf(body) });
          counts.create += 1;
        } else counts.refused += 1;
      } else if (roll <= 17) {
        const id = pick(ids);
        const current = model.get(id);
        let res;
        if (roll <= 12 && current.status === "active") {
          const body = randomBody(i);
          delete body.confirmDuplicate;
          res = await h.edit(who, g.id, id, { ...body, version: current.version });
          if (res.status === 200) {
            model.set(id, { status: "active", version: res.body.data.expense.version, nets: netsOf(body) });
            counts.edit += 1;
          }
        } else if (current.status === "active") {
          res = await h.del(who, g.id, id, current.version);
          if (res.status === 200) {
            model.set(id, { ...current, status: "deleted", version: res.body.data.expense.version });
            counts.delete += 1;
          }
        } else {
          res = await h.restore(who, g.id, id, current.version);
          if (res.status === 200) {
            model.set(id, { ...current, status: "active", version: res.body.data.expense.version });
            counts.restore += 1;
          }
        }
        // refusals that are correct: amounts that can't split, former members involved
        assert.ok([200, 409, 422].includes(res.status), `${label}: ${res.status} ${JSON.stringify(res.body)}`);
        if (res.status !== 200) counts.refused += 1;
      } else {
        // a non-owner leaves: allowed only at zero, refused otherwise
        const candidates = [...active].filter((id) => id !== g.m.a);
        if (candidates.length > 2) {
          const id = pick(candidates);
          if (rnd.int(0, 2) === 0) {
            // bring them to zero the only way Phase 4 allows: delete every active expense involving them
            for (const [expenseId, e] of model) {
              if (e.status !== "active" || !e.nets.has(id)) continue;
              const res = await h.del("a", g.id, expenseId, e.version);
              h.expectStatus(res, 200);
              model.set(expenseId, { ...e, status: "deleted", version: res.body.data.expense.version });
              counts.delete += 1;
            }
          }
          const balance = modelBalances().get(id);
          const res = await leave(memberOf.get(id), g.id);
          if (balance === 0n) {
            h.expectStatus(res, 200);
            active.delete(id);
            counts.leave += 1;
          } else {
            assert.ok([409, 422].includes(res.status), `${label} leave with ${balance}: ${res.status}`);
            counts.refusedLeave += 1;
          }
        }
      }
      if (i % 25 === 24) await checkpoint(label);
    }
    assert.ok(counts.create > 100 && counts.edit > 50 && counts.delete > 20 && counts.restore > 5, JSON.stringify(counts));
    assert.ok(counts.refusedLeave > 0 && counts.leave > 0, `leave and leave refusals exercised: ${JSON.stringify(counts)}`);
    console.log(`[simulation] seed ${SEED}: ${JSON.stringify(counts)}`);
  });
});
