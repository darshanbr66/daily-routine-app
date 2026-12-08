/**
 * Split & Settle Phase 4, Step 4.2 — verified balances, the balances
 * endpoints, failure classification and locks with incident references
 * (phase-4 plan §6.1, §6.3, §6.4, §7, §10).
 *
 * Integration tests against the real app on a single-node replica set.
 * Corruption is written with the raw driver, as a bug or a manual edit
 * would, so the model-level guards don't stop it.
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile } = require("./helpers/reconcile");
const { referenceSimplify, referenceNettedPairs, flowsOf } = require("./helpers/reference");

const h = createHarness();
const { base } = h;
let lockService;

before(async () => {
  await h.start();
  lockService = require("../../src/services/split/lock.service.js");
  for (const [key, first] of [
    ["a", "Asha"],
    ["b", "Bala"],
    ["c", "Chitra"],
    ["d", "Dev"],
    ["e", "Esha"],
  ]) {
    await h.makeUser(key, first, "Test");
  }
  // an application administrator: no Split & Settle rights at all
  const admin = await h.User.create({ firstName: "App", lastName: "Admin", email: "admin@example.test", password: "x".repeat(60), role: "admin" });
  h.users.admin = { id: String(admin._id), token: h.generateAccessToken({ id: admin._id, email: "admin@example.test", role: "admin" }) };
});

after(() => h.stop());

const ok = (res, status = 200, code) => h.expectStatus(res, status, code);
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const db = () => mongoose.connection;

const getBalances = (who, groupId, query = {}) => h.api().get(`${base}/groups/${groupId}/balances`).query(query).set(h.as(who));
const getMember = (who, groupId, memberId, query = {}) =>
  h.api().get(`${base}/groups/${groupId}/balances/${memberId}`).query(query).set(h.as(who));
const getGroup = (who, groupId) => h.api().get(`${base}/groups/${groupId}`).set(h.as(who));
const leave = (who, groupId) => h.api().post(`${base}/groups/${groupId}/leave`).set(h.as(who)).set("Idempotency-Key", newKey()).send({});

const storedGroup = (groupId) => db().collection("split_groups").findOne({ _id: oid(groupId) });

/** Ledger balances and edges straight from the collection (independent of the service). */
const rawLedger = async (groupId) => {
  const entries = await db().collection("split_ledger_entries").find({ group: oid(groupId) }).toArray();
  const balances = new Map();
  const edges = [];
  for (const e of entries) {
    for (const p of e.postings) balances.set(String(p.member), (balances.get(String(p.member)) || 0n) + BigInt(p.deltaMinor));
    for (const x of e.edges) edges.push({ from: String(x.from), to: String(x.to), amountMinor: x.amountMinor });
  }
  return { balances, edges };
};

const flowMap = (rows) =>
  flowsOf(rows.map((r) => ({ from: r.fromMemberId, to: r.toMemberId, amountMinor: r.amountMinor })));

const sameNonZero = (actual, expected) => {
  const a = [...actual].filter(([, v]) => v !== 0n).sort();
  const e = [...expected].filter(([, v]) => v !== 0n).sort();
  assert.deepEqual(a, e);
};

/** Raw corruption helpers. */
const setCache = (groupId, memberId, value) =>
  db()
    .collection("split_groups")
    .updateOne({ _id: oid(groupId), "members._id": oid(memberId) }, { $set: { "members.$.balanceMinor": value } });

const rawEntry = (groupId, sequence, postings, edges) => ({
  _id: new mongoose.Types.ObjectId(),
  group: oid(groupId),
  sequence,
  kind: "correction",
  source: { type: "recovery", id: new mongoose.Types.ObjectId(), version: 1 },
  reverses: null,
  postings: postings.map(([member, deltaMinor]) => ({ member: oid(member), deltaMinor })),
  edges: edges.map(([from, to, amountMinor]) => ({ from: oid(from), to: oid(to), amountMinor })),
  currency: "INR",
  actorUser: null,
  createdAt: new Date(),
});

/* ================================================================== */

describe("GET /groups/:id/balances — all five split methods, multiple payers", () => {
  test("ledger figures, Σ = 0, suggestions and pairwise rows reproduce every balance; match the reference", async () => {
    const g = await h.group("a", ["b", "c", "d", "e"]);
    const { m } = g;
    const bodies = [
      h.expenseBody(m, { description: "Equal", amountMinor: 100001, payers: [{ memberId: m.a, paidMinor: 60000 }, { memberId: m.b, paidMinor: 40001 }], splitInput: { participants: [m.a, m.b, m.c] } }),
      h.expenseBody(m, { description: "Exact", amountMinor: 10000, payers: [{ memberId: m.c, paidMinor: 10000 }], splitMethod: "exact", splitInput: { exact: [{ memberId: m.a, amountMinor: 2500 }, { memberId: m.d, amountMinor: 7500 }] } }),
      h.expenseBody(m, { description: "Percent", amountMinor: 9999, payers: [{ memberId: m.d, paidMinor: 9999 }], splitMethod: "percentage", splitInput: { percent: [{ memberId: m.a, bps: 3333 }, { memberId: m.b, bps: 3333 }, { memberId: m.e, bps: 3334 }] } }),
      h.expenseBody(m, { description: "Shares", amountMinor: 70000, payers: [{ memberId: m.e, paidMinor: 1 }, { memberId: m.b, paidMinor: 69999 }], splitMethod: "shares", splitInput: { shares: [{ memberId: m.a, shareUnits: 150 }, { memberId: m.c, shareUnits: 100 }, { memberId: m.d, shareUnits: 50 }] } }),
      h.expenseBody(m, {
        description: "Itemized",
        amountMinor: 141250,
        payers: [{ memberId: m.a, paidMinor: 100000 }, { memberId: m.d, paidMinor: 41250 }],
        splitMethod: "itemized",
        splitInput: {
          items: [
            { label: "Pizza", amountMinor: 60000, consumers: [{ memberId: m.a }, { memberId: m.b }] },
            { label: "Pasta", amountMinor: 35000, consumers: [{ memberId: m.c }] },
            { label: "Drinks", amountMinor: 30000, consumers: [{ memberId: m.a }, { memberId: m.e }, { memberId: m.c, shareUnits: 150 }] },
          ],
          adjustments: { taxMinor: 6250, serviceMinor: 0, tipMinor: 12000, discountMinor: 2000 },
        },
      }),
    ];
    for (const body of bodies) await h.created("a", g.id, body);

    const data = ok(await getBalances("b", g.id)).data;
    const stored = await storedGroup(g.id);
    assert.equal(data.balanceStatus, "verified");
    assert.equal(data.source, "ledger");
    assert.equal(data.asOfSequence, stored.ledgerSeq);
    assert.equal(data.currency, "INR");
    assert.deepEqual(data.financialLock, { locked: false });
    assert.deepEqual(data.pendingSettlements, []);
    assert.equal(data.defaultView, "suggested");
    assert.equal(data.reconciliation.state, "checking"); // no full reconciliation has run yet (Step 4.5)

    const { balances: ledger, edges } = await rawLedger(g.id);
    const fromApi = new Map(data.balances.map((r) => [r.memberId, BigInt(r.balanceMinor)]));
    sameNonZero(fromApi, ledger);
    assert.equal([...fromApi.values()].reduce((x, y) => x + y, 0n), 0n, "I1: Σ balances = 0");
    for (const row of data.balances) {
      assert.ok(Number.isSafeInteger(row.balanceMinor));
      assert.equal(row.direction, row.balanceMinor > 0 ? "owed" : row.balanceMinor < 0 ? "owes" : "settled");
      assert.equal(row.status, "active");
    }
    // I2, I3: both views reproduce every balance exactly
    sameNonZero(flowMap(data.pairwiseBreakdown), fromApi);
    sameNonZero(flowMap(data.suggestedPayments), fromApi);
    // independent reference implementations
    const reference = referenceSimplify(data.balances.map((r) => ({ memberId: r.memberId, balanceMinor: r.balanceMinor }))).result;
    assert.deepEqual(data.suggestedPayments.map((r) => ({ from: r.fromMemberId, to: r.toMemberId, amountMinor: r.amountMinor })), reference);
    assert.deepEqual(
      data.pairwiseBreakdown.map((r) => ({ from: r.fromMemberId, to: r.toMemberId, amountMinor: r.amountMinor })),
      referenceNettedPairs(edges)
    );
    assert.ok(data.pairwiseBreakdown.every((r) => r.involvesFormerMember === false));
    assert.ok(data.suggestedPayments.length <= data.balances.filter((r) => r.balanceMinor !== 0).length - 1);
    // the group view and the expense responses carry the same verified figures
    const view = ok(await getGroup("b", g.id)).data;
    for (const member of view.members) assert.equal(member.balanceMinor, Number(fromApi.get(member.id) || 0n));
    await reconcile(g.id);
  });

  test("edits, deletes and restores: balances follow the ledger exactly", async () => {
    const g = await h.group();
    const e1 = await h.created("a", g.id, h.expenseBody(g.m, { amountMinor: 1000, payers: [{ memberId: g.m.a, paidMinor: 1000 }] }));
    const e2 = await h.created("b", g.id, h.expenseBody(g.m, { description: "Taxi", amountMinor: 301, payers: [{ memberId: g.m.b, paidMinor: 301 }] }));
    ok(await h.edit("a", g.id, e1.expense.id, h.editable(e1.expense, { amountMinor: 1001, payers: [{ memberId: g.m.a, paidMinor: 1001 }] })));
    ok(await h.del("b", g.id, e2.expense.id, 1));
    ok(await h.restore("b", g.id, e2.expense.id, 2));
    ok(await h.del("a", g.id, e1.expense.id, 2));
    const data = ok(await getBalances("c", g.id)).data;
    const { balances: ledger } = await rawLedger(g.id);
    sameNonZero(new Map(data.balances.map((r) => [r.memberId, BigInt(r.balanceMinor)])), ledger);
    // only Taxi (301 by b for a, b, c) is active: a −101, b +200, c −100 (extra paisa to the lowest id)
    const sorted = [g.m.a, g.m.b, g.m.c].sort();
    const shares = new Map(sorted.map((id, i) => [id, i === 0 ? 101 : 100]));
    assert.equal(data.balances.find((r) => r.memberId === g.m.b).balanceMinor, 301 - shares.get(g.m.b));
    assert.equal(data.balances.find((r) => r.memberId === g.m.d).balanceMinor, 0);
    assert.equal(data.balances.find((r) => r.memberId === g.m.d).direction, "settled");
    await reconcile(g.id);
  });

  test("view parameter and the simplifyDebts setting choose defaultView; bad parameters are 400", async () => {
    const g = await h.group();
    assert.equal(ok(await getBalances("a", g.id, { view: "pairwise" })).data.defaultView, "pairwise");
    ok(await h.api().patch(`${base}/groups/${g.id}`).set(h.as("a")).send({ settings: { simplifyDebts: false } }));
    assert.equal(ok(await getBalances("a", g.id)).data.defaultView, "pairwise");
    ok(await getBalances("a", g.id, { view: "debts" }), 400, "VALIDATION_ERROR");
    ok(await getBalances("a", g.id, { other: "1" }), 400, "VALIDATION_ERROR");
    ok(await h.api().get(`${base}/groups/${g.id}/balances?view=a&view=b`).set(h.as("a")), 400, "VALIDATION_ERROR");
  });

  test("empty group: verified, everyone settled, no suggestions or rows", async () => {
    const g = await h.group();
    const data = ok(await getBalances("a", g.id)).data;
    assert.equal(data.balanceStatus, "verified");
    assert.equal(data.asOfSequence, 0);
    assert.equal(data.reconciliation.state, "verified");
    assert.ok(data.balances.every((r) => r.balanceMinor === 0 && r.direction === "settled"));
    assert.deepEqual([data.suggestedPayments, data.pairwiseBreakdown], [[], []]);
  });
});

describe("access: former members, non-members, app administrators", () => {
  test("WE-5 via the API: a zero-balance former member is in the pairwise breakdown, never in suggestions", async () => {
    const g = await h.group();
    const { m } = g;
    // d pays 100 for c; b pays 100 for d → d nets 0 but has pairwise rows
    await h.created("a", g.id, h.expenseBody(m, { description: "For c", amountMinor: 10000, payers: [{ memberId: m.d, paidMinor: 10000 }], splitMethod: "exact", splitInput: { exact: [{ memberId: m.c, amountMinor: 10000 }] } }));
    await h.created("a", g.id, h.expenseBody(m, { description: "For d", amountMinor: 10000, payers: [{ memberId: m.b, paidMinor: 10000 }], splitMethod: "exact", splitInput: { exact: [{ memberId: m.d, amountMinor: 10000 }] } }));
    ok(await leave("d", g.id));

    const data = ok(await getBalances("a", g.id)).data;
    const dRow = data.balances.find((r) => r.memberId === m.d);
    assert.deepEqual(dRow, { memberId: m.d, status: "left", balanceMinor: 0, direction: "settled" });
    assert.deepEqual(data.suggestedPayments, [{ fromMemberId: m.c, toMemberId: m.b, amountMinor: 10000 }]);
    const involvingD = data.pairwiseBreakdown.filter((r) => r.fromMemberId === m.d || r.toMemberId === m.d);
    assert.equal(involvingD.length, 2);
    assert.ok(involvingD.every((r) => r.involvesFormerMember));

    // the former member sees only their own row and rows that involve them
    const own = ok(await getBalances("d", g.id)).data;
    assert.deepEqual(own.balances, [dRow]);
    assert.deepEqual(own.suggestedPayments, []);
    assert.ok(own.pairwiseBreakdown.length === 2 && own.pairwiseBreakdown.every((r) => r.fromMemberId === m.d || r.toMemberId === m.d));
    ok(await getMember("d", g.id, m.d));
    ok(await getMember("d", g.id, m.c), 404, "NOT_FOUND");
    ok(await getMember("a", g.id, m.d)); // active members may open a former member
    await reconcile(g.id);
  });

  test("non-members and application administrators get 404; no token 401", async () => {
    const g = await h.group("a", ["b", "c"]);
    await h.created("a", g.id, h.expenseBody(g.m));
    for (const who of ["e", "admin"]) {
      ok(await getBalances(who, g.id), 404, "NOT_FOUND");
      ok(await getMember(who, g.id, g.m.a), 404, "NOT_FOUND");
    }
    ok(await h.api().get(`${base}/groups/${g.id}/balances`), 401);
    ok(await getBalances("a", new mongoose.Types.ObjectId().toHexString()), 404, "NOT_FOUND");
    ok(await getMember("a", g.id, new mongoose.Types.ObjectId().toHexString()), 404, "NOT_FOUND");
    ok(await getMember("a", g.id, "not-an-id"), 404, "NOT_FOUND");
  });

  test("no route can lock, unlock, reconcile or correct", async () => {
    const g = await h.group();
    for (const path of ["lock", "unlock", "reconcile", "corrections", "balances/reconcile", "balances/unlock"]) {
      for (const method of ["post", "put", "patch", "delete"]) {
        const res = await h.api()[method](`${base}/groups/${g.id}/${path}`).set(h.as("a")).send({});
        assert.equal(res.status, 404, `${method} ${path}`);
      }
    }
    assert.equal((await storedGroup(g.id)).financialLock.state, "unlocked");
  });

  test("expense write responses: a former member's replay shows only their own balance row", async () => {
    const g = await h.group();
    const key = newKey();
    // c pays 300 for a+c and a pays 300 for a+c → c nets 0 and may leave
    const first = ok(await h.create("c", g.id, h.expenseBody(g.m, { description: "C pays", amountMinor: 300, payers: [{ memberId: g.m.c, paidMinor: 300 }], splitInput: { participants: [g.m.a, g.m.c] } }), key), 201).data;
    assert.equal(first.balances.members.length, 4);
    assert.equal(first.balances.balanceStatus, "verified");
    await h.created("a", g.id, h.expenseBody(g.m, { description: "A pays", amountMinor: 300, payers: [{ memberId: g.m.a, paidMinor: 300 }], splitInput: { participants: [g.m.a, g.m.c] } }));
    ok(await leave("c", g.id));
    const body = h.expenseBody(g.m, { description: "C pays", amountMinor: 300, payers: [{ memberId: g.m.c, paidMinor: 300 }], splitInput: { participants: [g.m.a, g.m.c] } });
    const replay = await h.create("c", g.id, body, key);
    ok(replay, 200);
    assert.equal(replay.headers["idempotent-replayed"], "true");
    assert.deepEqual(replay.body.data.balances.members, [{ memberId: g.m.c, balanceMinor: 0 }]);
  });
});

describe("GET /groups/:id/balances/:memberId — history with running balance", () => {
  test("pages of 20, newest first; running balance is the balance after each entry", async () => {
    const g = await h.group();
    for (let i = 0; i < 23; i += 1) {
      const payer = i % 3 === 0 ? g.m.b : g.m.a;
      await h.created("a", g.id, h.expenseBody(g.m, { description: `E${i}`, amountMinor: 1000 + i, payers: [{ memberId: payer, paidMinor: 1000 + i }] }));
    }
    // one deleted expense: an expense_reversal entry
    const extra = await h.created("a", g.id, h.expenseBody(g.m, { description: "Undo", amountMinor: 777, payers: [{ memberId: g.m.c, paidMinor: 777 }] }));
    ok(await h.del("a", g.id, extra.expense.id, 1));

    const first = ok(await getMember("b", g.id, g.m.b)).data;
    assert.equal(first.balanceStatus, "verified");
    assert.equal(first.history.items.length, 20);
    assert.ok(first.history.nextCursor);
    const second = ok(await getMember("b", g.id, g.m.b, { cursor: first.history.nextCursor })).data;
    assert.equal(second.history.nextCursor, null);
    const items = [...first.history.items, ...second.history.items];
    assert.equal(items.length, 25);
    assert.deepEqual(items.map((x) => x.sequence), [...items.map((x) => x.sequence)].sort((x, y) => y - x));
    assert.equal(items[0].runningBalanceMinor, first.member.balanceMinor);
    for (let i = 0; i < items.length - 1; i += 1) {
      assert.equal(items[i + 1].runningBalanceMinor, items[i].runningBalanceMinor - items[i].deltaMinor);
    }
    const last = items[items.length - 1];
    assert.equal(last.runningBalanceMinor - last.deltaMinor, 0, "before the first entry the balance was 0");
    assert.ok(items.some((x) => x.kind === "expense_reversal" && x.description === "Undo"));
    assert.ok(items.every((x) => typeof x.expenseId === "string" && Number.isSafeInteger(x.deltaMinor) && x.deltaMinor !== 0));
    // the member's pairwise rows all involve them and reproduce their balance
    assert.ok(first.pairwiseBreakdown.every((r) => r.fromMemberId === g.m.b || r.toMemberId === g.m.b));
    const flow = flowMap(first.pairwiseBreakdown).get(g.m.b) || 0n;
    assert.equal(flow, BigInt(first.member.balanceMinor));
    ok(await getMember("b", g.id, g.m.b, { cursor: "garbage" }), 400, "VALIDATION_ERROR");
    ok(await getMember("b", g.id, g.m.b, { page: "2" }), 400, "VALIDATION_ERROR");
    await reconcile(g.id);
  });
});

describe("verification failures: no figures, lock, classification (P4, P6, I8, I9)", () => {
  const expectUnverified = async (groupId, who, reason, { route = "balances" } = {}) => {
    const res = route === "balances" ? await getBalances(who, groupId) : await getGroup(who, groupId);
    const data = ok(res).data;
    assert.equal(data.balanceStatus, "unverified", JSON.stringify(data));
    const stored = await storedGroup(groupId);
    assert.equal(stored.financialLock.state, "locked");
    assert.equal(stored.financialLock.reason, reason);
    assert.match(stored.financialLock.incidentId, lockService.INCIDENT_ID_PATTERN);
    assert.equal(data.financialLock.reference, stored.financialLock.publicRef);
    const text = JSON.stringify(data);
    assert.doesNotMatch(text, /INC-|cache_drift|reconciliation_failed|ledger_invariant/);
    if (route === "balances") {
      assert.ok(data.balances.every((r) => r.balanceMinor === null && r.direction === null));
      assert.deepEqual([data.suggestedPayments, data.pairwiseBreakdown], [[], []]);
    }
    // the next read finds the group locked
    const again = ok(await getBalances(who, groupId)).data;
    assert.equal(again.balanceStatus, "locked");
    assert.equal(again.reconciliation.state, "under_review");
    return stored;
  };

  test("offsetting cache drift → cache_drift", async () => {
    const g = await h.group();
    await h.created("a", g.id, h.expenseBody(g.m));
    await setCache(g.id, g.m.b, -29900);
    await setCache(g.id, g.m.c, -30100);
    await expectUnverified(g.id, "a", "cache_drift");
  });

  test("an entry beyond ledgerSeq → reconciliation_failed", async () => {
    const g = await h.group();
    await h.created("a", g.id, h.expenseBody(g.m));
    await db().collection("split_ledger_entries").insertOne(rawEntry(g.id, 2, [[g.m.a, 5], [g.m.b, -5]], [[g.m.b, g.m.a, 5]]));
    await expectUnverified(g.id, "b", "reconciliation_failed", { route: "group" });
  });

  test("a missing entry (gap) → reconciliation_failed", async () => {
    const g = await h.group();
    await h.created("a", g.id, h.expenseBody(g.m, { description: "One" }));
    await h.created("a", g.id, h.expenseBody(g.m, { description: "Two" }));
    await db().collection("split_ledger_entries").deleteOne({ group: oid(g.id), sequence: 1 });
    await expectUnverified(g.id, "a", "reconciliation_failed");
  });

  test("a posting to a non-member is structural (reconciliation_failed), never cache_drift (P6)", async () => {
    const g = await h.group();
    await h.created("a", g.id, h.expenseBody(g.m));
    const stranger = new mongoose.Types.ObjectId().toHexString();
    await db().collection("split_ledger_entries").insertOne(rawEntry(g.id, 2, [[g.m.a, 5], [stranger, -5]], [[stranger, g.m.a, 5]]));
    await db().collection("split_groups").updateOne({ _id: oid(g.id) }, { $inc: { ledgerSeq: 1 } });
    await setCache(g.id, g.m.a, 60005);
    await expectUnverified(g.id, "a", "reconciliation_failed");
  });

  test("edges that don't reproduce the postings are caught by the pairwise check", async () => {
    const g = await h.group();
    await h.created("a", g.id, h.expenseBody(g.m));
    // balanced postings and cache, but the edge points the wrong way
    await db().collection("split_ledger_entries").insertOne(rawEntry(g.id, 2, [[g.m.a, 5], [g.m.b, -5]], [[g.m.a, g.m.b, 5]]));
    await db().collection("split_groups").updateOne({ _id: oid(g.id) }, { $inc: { ledgerSeq: 1, "members.$[a].balanceMinor": 5, "members.$[b].balanceMinor": -5 } }, { arrayFilters: [{ "a._id": oid(g.m.a) }, { "b._id": oid(g.m.b) }] });
    // the group view (no pairwise check) still verifies; the balances endpoint does not
    assert.equal(ok(await getGroup("a", g.id)).data.balanceStatus, "verified");
    await expectUnverified(g.id, "a", "reconciliation_failed");
  });

  test("groups list: a drifted viewer balance → that card unverified, the group locked; others unaffected", async () => {
    const good = await h.group();
    const bad = await h.group();
    await h.created("a", good.id, h.expenseBody(good.m));
    await h.created("a", bad.id, h.expenseBody(bad.m));
    await db().collection("split_ledger_entries").insertOne(rawEntry(bad.id, 9, [[bad.m.a, 5], [bad.m.b, -5]], [[bad.m.b, bad.m.a, 5]]));
    const cards = ok(await h.api().get(`${base}/groups`).set(h.as("a"))).data;
    const badCard = cards.find((x) => x.id === bad.id);
    const goodCard = cards.find((x) => x.id === good.id);
    assert.deepEqual([badCard.myBalanceMinor, badCard.balanceStatus, badCard.financialLock.locked], [null, "unverified", true]);
    assert.deepEqual([goodCard.myBalanceMinor, goodCard.balanceStatus], [60000, "verified"]);
    assert.equal((await storedGroup(bad.id)).financialLock.reason, "reconciliation_failed");
    // next time the card is simply "locked"
    const again = ok(await h.api().get(`${base}/groups`).set(h.as("a"))).data.find((x) => x.id === bad.id);
    assert.deepEqual([again.myBalanceMinor, again.balanceStatus], [null, "locked"]);
  });
});

describe("locks: incident ids, public reference, attachIncident, operator identity (P7, P9, S5)", () => {
  test("lockGroup validates reason, origin, operator id and incident id", async () => {
    const g = await h.group();
    const bad = [
      { reason: "test" },
      { reason: "operator" }, // system lock with the operator reason
      { reason: "cache_drift", operatorId: "op:x" }, // system lock with an operator
      { reason: "operator", lockedBy: "operator" }, // no operator id
      { reason: "operator", lockedBy: "operator", operatorId: h.users.a.id }, // a user id is not an operator identity
      { reason: "operator", lockedBy: h.users.a.id },
      { reason: "cache_drift", incidentId: "INC-1" },
    ];
    for (const options of bad) await assert.rejects(lockService.lockGroup(g.id, options), undefined, JSON.stringify(options));
    assert.equal((await storedGroup(g.id)).financialLock.state, "unlocked");
  });

  test("a lock stores incident id and public reference; activity carries only the public reference", async () => {
    const g = await h.group();
    const outcome = await lockService.lock(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1", incidentId: "INC-20261208-0badc0de" });
    assert.equal(outcome.locked, true);
    const lock = (await storedGroup(g.id)).financialLock;
    assert.equal(lock.incidentId, "INC-20261208-0badc0de");
    assert.match(lock.publicRef, lockService.PUBLIC_REF_PATTERN);
    assert.deepEqual([lock.reason, lock.lockedBy, lock.lockedByOperatorId], ["operator", "operator", "op:ops-1"]);
    const activity = await db().collection("split_activities").findOne({ group: oid(g.id), action: "group_locked" });
    assert.equal(activity.summary.publicRef, lock.publicRef);
    assert.doesNotMatch(JSON.stringify(activity), /INC-|op:ops-1/);
    // members see only message, reference and date
    const view = ok(await getGroup("c", g.id)).data;
    assert.deepEqual(Object.keys(view.financialLock).sort(), ["locked", "message", "reference", "since"]);
    assert.doesNotMatch(JSON.stringify(view), /INC-|op:ops-1|"operator"/);
  });

  test("public references are well-formed and distinct", () => {
    const refs = new Set(Array.from({ length: 2000 }, () => lockService.newPublicRef()));
    assert.equal(refs.size, 2000);
    for (const ref of refs) assert.match(ref, lockService.PUBLIC_REF_PATTERN);
    assert.match(lockService.newIncidentId(new Date("2026-12-08T23:59:59Z")), /^INC-20261208-[0-9a-f]{8}$/);
  });

  test("attachIncident never changes the original lock; duplicates are ignored; at most 20 related", async () => {
    const g = await h.group();
    await lockService.lock(g.id, { reason: "cache_drift", incidentId: "INC-20261208-00000001" });
    const original = (await storedGroup(g.id)).financialLock;
    assert.equal(await lockService.attachIncident(g.id, "INC-20261208-00000001", { reason: "cache_drift" }), "duplicate");
    for (let i = 2; i <= 21; i += 1) {
      const id = `INC-20261208-${String(i).padStart(8, "0")}`;
      assert.equal(await lockService.attachIncident(g.id, id, { reason: "reconciliation_failed" }), "appended");
    }
    assert.equal(await lockService.attachIncident(g.id, "INC-20261208-000000ff", { reason: "reconciliation_failed" }), "full");
    assert.equal(await lockService.attachIncident(g.id, "INC-20261208-00000002", { reason: "reconciliation_failed" }), "duplicate");
    const after = (await storedGroup(g.id)).financialLock;
    for (const field of ["reason", "incidentId", "publicRef", "lockedBy", "lockedByOperatorId"]) assert.deepEqual(after[field], original[field], field);
    assert.equal(after.lockedAt.getTime(), original.lockedAt.getTime());
    assert.equal(after.relatedIncidents.length, lockService.MAX_RELATED_INCIDENTS);
    const attached = await db().collection("split_activities").countDocuments({ group: oid(g.id), action: "lock_incident_attached" });
    assert.equal(attached, 20);
    // an unlocked group can't take an incident
    const other = await h.group();
    assert.equal(await lockService.attachIncident(other.id, "INC-20261208-00000003", { reason: "cache_drift" }), "not_locked");
    await assert.rejects(lockService.attachIncident(g.id, "INC-bad", { reason: "cache_drift" }));
  });

  test("a lock stored before Phase 4 (no incident, no reference) gets both on attach, keeping reason and time", async () => {
    const g = await h.group();
    const lockedAt = new Date("2026-11-01T10:00:00Z");
    await db().collection("split_groups").updateOne(
      { _id: oid(g.id) },
      { $set: { financialLock: { state: "locked", reason: "test", incidentId: null, lockedAt, lockedBy: "system" } } }
    );
    const before = ok(await getGroup("a", g.id)).data;
    assert.deepEqual(before.financialLock, { locked: true, message: before.financialLock.message, reference: null, since: "2026-11-01" });
    assert.equal(await lockService.attachIncident(g.id, "INC-20261208-0000abcd", { reason: "reconciliation_failed" }), "set");
    const lock = (await storedGroup(g.id)).financialLock;
    assert.deepEqual([lock.reason, lock.incidentId, lock.lockedAt.getTime()], ["test", "INC-20261208-0000abcd", lockedAt.getTime()]);
    assert.match(lock.publicRef, lockService.PUBLIC_REF_PATTERN);
  });

  test("concurrent system failures on one group: one lock, the other incidents attached", async () => {
    const g = await h.group();
    await Promise.all(Array.from({ length: 5 }, () => lockService.lockForFailure(g.id, "cache_drift")));
    const lock = (await storedGroup(g.id)).financialLock;
    assert.equal(lock.state, "locked");
    assert.equal(lock.relatedIncidents.length, 4);
    assert.equal(await db().collection("split_activities").countDocuments({ group: oid(g.id), action: "group_locked" }), 1);
    assert.equal(await db().collection("split_activities").countDocuments({ group: oid(g.id), action: "lock_incident_attached" }), 4);
  });

  test("423 GROUP_LOCKED carries the public reference and date, never amounts or internal ids", async () => {
    const g = await h.group();
    await h.created("a", g.id, h.expenseBody(g.m));
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1" });
    const body = ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "Blocked" })), 423, "GROUP_LOCKED");
    const lock = (await storedGroup(g.id)).financialLock;
    assert.deepEqual(body.details, { reason: body.message, reference: lock.publicRef, since: lock.lockedAt.toISOString().slice(0, 10) });
    assert.doesNotMatch(JSON.stringify(body), /INC-|op:|Minor|60000|30000/);
  });
});

describe("concurrency: reads racing writes and locks", () => {
  test("balances reads racing expense writes never give a false 'unverified'", async () => {
    const g = await h.group();
    const writes = Array.from({ length: 10 }, (_, i) =>
      h.createRetrying(i % 2 ? "a" : "b", g.id, h.expenseBody(g.m, { description: `Race ${i}`, amountMinor: 1000 + i, payers: [{ memberId: g.m.c, paidMinor: 1000 + i }] }))
    );
    const reads = Array.from({ length: 20 }, (_, i) => (i % 2 ? getBalances("a", g.id) : getMember("c", g.id, g.m.c)));
    const results = await Promise.all([...writes, ...reads]);
    for (const res of results.slice(0, 10)) ok(res, 201);
    for (const res of results.slice(10)) {
      const data = ok(res).data;
      assert.equal(data.balanceStatus, "verified", JSON.stringify(data));
    }
    assert.equal((await storedGroup(g.id)).financialLock.state, "unlocked");
    await reconcile(g.id);
  });

  test("a lock racing reads: every response is either verified with figures or locked without any", async () => {
    const g = await h.group();
    await h.created("a", g.id, h.expenseBody(g.m));
    const reads = Array.from({ length: 24 }, (_, i) => [getBalances, (w, id) => getGroup(w, id), (w, id) => h.api().get(`${base}/groups/${id}/expenses`).set(h.as(w))][i % 3]("b", g.id));
    const [, ...results] = await Promise.all([lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1" }), ...reads]);
    let lockedSeen = 0;
    for (const res of results) {
      const data = ok(res).data;
      const text = JSON.stringify(data);
      const locked = data.items ? data.items.every((x) => x.financialsHidden) : data.balanceStatus === "locked";
      if (locked) {
        lockedSeen += 1;
        assert.doesNotMatch(text, /"(amountMinor|balanceMinor|paidMinor|shareMinor)":-?\d/);
      } else {
        assert.ok(data.items ? data.items.every((x) => x.financialsHidden === false) : data.balanceStatus === "verified", text);
      }
    }
    const after = ok(await getBalances("b", g.id)).data;
    assert.equal(after.balanceStatus, "locked");
    assert.ok(lockedSeen >= 0);
  });
});
