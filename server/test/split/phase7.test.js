/**
 * Split & Settle Phase 7 — overall balances (ADR-026), dashboard card and
 * home, spending analytics (financial rules §13, FR-7.3: totals = list),
 * personal expenses (FR-7.1: never in any balance).
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile } = require("./helpers/reconcile");

const h = createHarness();
const { base } = h;
let lockService;

before(async () => {
  await h.start();
  lockService = require("../../src/services/split/lock.service.js");
  for (const name of ["SplitSettlement", "SplitSettlementTransition", "SplitOutbox", "SplitNotification", "SplitUserPreferences"]) await require(`../../src/models/split/${name}.js`).init();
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
const get = (who, path) => h.api().get(`${base}${path}`).set(h.as(who));
const send = (who, method, path, body, key = newKey()) => h.api()[method](`${base}${path}`).set(h.as(who)).set("Idempotency-Key", key).send(body);
const today = new Date().toISOString().slice(0, 10);
const personOf = (data, who) => data.people.find((p) => p.userId === h.users[who].id);

describe("overall balances (ADR-026)", () => {
  let g1;
  let g2;
  test("sum of verified pairwise balances across shared groups, direct included; per-group rows", async () => {
    g1 = await h.group("a", ["b", "c"]);
    g2 = await h.group("b", ["a", "c"]);
    // g1: a paid 900 for a,b,c → b owes a 300, c owes a 300
    await h.created("a", g1.id, h.expenseBody(g1.m, { amountMinor: 900, payers: [{ memberId: g1.m.a, paidMinor: 900 }], splitInput: { participants: [g1.m.a, g1.m.b, g1.m.c] } }));
    // g2: b paid 400 for a,b → a owes b 200
    await h.created("b", g2.id, h.expenseBody(g2.m, { amountMinor: 400, payers: [{ memberId: g2.m.b, paidMinor: 400 }], splitInput: { participants: [g2.m.a, g2.m.b] } }));
    // direct a–b: b paid 100 for a → a owes b 100
    const direct = ok(await h.api().post(`${base}/direct`).set(h.as("a")).send({ userId: h.users.b.id }), 201).data;
    const dm = Object.fromEntries(direct.members.map((m) => [m.userId === h.users.a.id ? "a" : "b", m.id]));
    await h.created("b", direct.id, h.expenseBody(dm, { amountMinor: 100, payers: [{ memberId: dm.b, paidMinor: 100 }], splitMethod: "exact", splitInput: { exact: [{ memberId: dm.a, amountMinor: 100 }] } }));

    const data = ok(await get("a", "/balances")).data;
    // with b: +300 (g1) −200 (g2) −100 (direct) = 0 → not listed; with c: +300 (g1)
    assert.equal(personOf(data, "b"), undefined);
    assert.equal(personOf(data, "c").netMinor, 300);
    assert.deepEqual([data.youOweMinor, data.youAreOwedMinor, data.netMinor, data.groupsBeingChecked], [0, 300, 300, 0]);
    const forB = ok(await get("b", "/balances")).data;
    assert.equal(personOf(forB, "c"), undefined, "b and c: nothing between them in pairwise terms");
    assert.equal(personOf(forB, "a"), undefined);
    const forC = ok(await get("c", "/balances")).data;
    assert.equal(personOf(forC, "a").netMinor, -300);
    assert.deepEqual(personOf(forC, "a").groups.map((x) => [x.groupId, x.netMinor]), [[g1.id, -300]]);
    const one = ok(await get("c", `/balances/people/u:${h.users.a.id}`)).data;
    assert.equal(one.person.netMinor, -300);
    ok(await get("c", "/balances/people/nonsense"), 400, "VALIDATION_ERROR");
  });

  test("locked or unverified groups are left out and counted; placeholders are separate people", async () => {
    const placeholder = ok(await h.api().post(`${base}/groups/${g1.id}/members`).set(h.as("a")).send({ displayName: "Ravi" }), 201).data.addedMemberId;
    await h.created("a", g1.id, h.expenseBody({ ...g1.m, r: placeholder }, { amountMinor: 50, payers: [{ memberId: g1.m.a, paidMinor: 50 }], splitMethod: "exact", splitInput: { exact: [{ memberId: placeholder, amountMinor: 50 }] } }));
    let data = ok(await get("a", "/balances")).data;
    const ravi = data.people.find((p) => p.placeholder && p.name === "Ravi");
    assert.equal(ravi.netMinor, 50);
    assert.equal(ravi.userId, null);
    await lockService.lockGroup(g1.id, { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    data = ok(await get("a", "/balances")).data;
    assert.equal(data.groupsBeingChecked, 1);
    assert.ok(!data.people.some((p) => p.groups.some((x) => x.groupId === g1.id)), "nothing from the locked group");
    assert.equal(personOf(data, "b").netMinor, -300, "g2 and direct remain: −200 −100");
  });
});

describe("personal expenses (FR-7.1)", () => {
  test("CRUD with idempotency and versions; private to the owner; never in any balance", async () => {
    const body = { description: "Coffee", category: "food", expenseDate: today, amountMinor: 25000 };
    const key = newKey();
    const created = ok(await send("d", "post", "/personal/expenses", body, key), 201).data.expense;
    assert.deepEqual([created.scope, created.amountMinor, created.version], ["personal", 25000, 1]);
    const replay = await send("d", "post", "/personal/expenses", body, key);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.data.expense.id, created.id);
    ok(await send("d", "post", "/personal/expenses", { ...body, amountMinor: 1 }, key), 422, "IDEMPOTENCY_KEY_REUSED");
    ok(await send("d", "post", "/personal/expenses", { description: "x", expenseDate: today, amountMinor: 0 }), 422, "INVALID_AMOUNT");
    ok(await send("d", "post", "/personal/expenses", { ...body, group: "x" }), 400, "VALIDATION_ERROR");
    ok(await send("d", "post", "/personal/expenses", body, "short"), 400, "IDEMPOTENCY_KEY_REQUIRED");

    ok(await get("e", `/personal/expenses/${created.id}`), 404);
    ok(await send("e", "put", `/personal/expenses/${created.id}`, { ...body, version: 1 }), 404);
    const edited = ok(await send("d", "put", `/personal/expenses/${created.id}`, { ...body, amountMinor: 30000, version: 1 })).data.expense;
    assert.equal(edited.version, 2);
    ok(await send("d", "put", `/personal/expenses/${created.id}`, { ...body, version: 1 }), 409, "EXPENSE_CONFLICT");
    const deleted = ok(await h.api().delete(`${base}/personal/expenses/${created.id}?version=2`).set(h.as("d")).set("Idempotency-Key", newKey())).data.expense;
    assert.equal(deleted.status, "deleted");
    assert.equal(ok(await get("d", "/personal/expenses")).data.items.length, 0);
    assert.equal(ok(await get("d", "/personal/expenses?includeDeleted=true")).data.items.length, 1);
    ok(await send("d", "post", `/personal/expenses/${created.id}/restore`, { version: 3 }));
    const stored = await mongoose.connection.collection("split_expenses").findOne({ _id: oid(created.id) });
    assert.deepEqual([stored.scope, stored.group, stored.currentLedgerEntry, stored.payers.length, stored.shares.length], ["personal", null, null, 0, 0]);
    assert.equal(await mongoose.connection.collection("split_ledger_entries").countDocuments({ "source.id": oid(created.id) }), 0);
    const bal = ok(await get("d", "/balances")).data;
    assert.deepEqual([bal.netMinor, bal.people.length], [0, 0]);
  });
});

describe("analytics and dashboard (§13, FR-7.3, C4)", () => {
  test("my share = group shares + personal; totals equal the list; settlements are not spending; locked groups excluded", async () => {
    const g = await h.group("e", ["d"]);
    await h.created("e", g.id, h.expenseBody(g.m, { category: "travel", amountMinor: 1001, payers: [{ memberId: g.m.e, paidMinor: 1001 }], splitInput: { participants: [g.m.d, g.m.e] } }));
    const s = ok(await send("d", "post", `/groups/${g.id}/settlements`, { fromMemberId: g.m.d, toMemberId: g.m.e, amountMinor: 500, currency: "INR" }), 201).data.settlement;
    ok(await send("e", "post", `/groups/${g.id}/settlements/${s.id}/confirm`, {}));
    const report = ok(await get("d", `/reports/spending?from=${today.slice(0, 8)}01&to=${today}&groupBy=category`)).data;
    const myGroupShare = report.items.filter((i) => i.scope === "group").reduce((sum, i) => sum + i.amountMinor, 0);
    assert.ok([500, 501].includes(myGroupShare), "d's share of 1001 split two ways (one of them carries the extra paisa)");
    assert.equal(report.totalMinor, report.items.reduce((sum, i) => sum + i.amountMinor, 0));
    assert.equal(report.totalMinor, report.buckets.reduce((sum, b) => sum + b.totalMinor, 0));
    assert.ok(report.items.some((i) => i.scope === "personal" && i.amountMinor === 30000));
    assert.ok(report.buckets.some((b) => b.key === "travel"));
    const byGroup = ok(await get("d", `/reports/spending?groupBy=group&scope=group&groupId=${g.id}`)).data;
    assert.deepEqual(byGroup.buckets.map((b) => [b.label, b.totalMinor]), [["Trip", myGroupShare]]);
    ok(await get("d", "/reports/spending?from=2026-12-31&to=2026-01-01"), 400, "VALIDATION_ERROR");
    ok(await get("d", "/reports/spending?groupBy=user"), 400, "VALIDATION_ERROR");

    const summary = ok(await get("d", "/dashboard/summary")).data;
    assert.deepEqual([summary.visible, summary.masked, summary.thisMonthMyShareMinor], [true, false, report.totalMinor]);
    assert.equal(summary.netMinor, ok(await get("d", "/balances")).data.netMinor);
    ok(await h.api().patch(`${base}/preferences`).set(h.as("d")).send({ dashboardCard: { maskAmounts: true } }));
    assert.equal(ok(await get("d", "/dashboard/summary")).data.masked, true);
    ok(await h.api().patch(`${base}/preferences`).set(h.as("d")).send({ dashboardCard: { visible: false } }));
    assert.deepEqual(ok(await get("d", "/dashboard/summary")).data, { visible: false });

    const home = ok(await get("e", "/dashboard")).data;
    assert.equal(home.pendingConfirmations, 0);
    ok(await send("d", "post", `/groups/${g.id}/settlements`, { fromMemberId: g.m.d, toMemberId: g.m.e, amountMinor: 1, currency: "INR", allowOverpayment: true }), 201);
    assert.equal(ok(await get("e", "/dashboard")).data.pendingConfirmations, 1);

    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    const locked = ok(await get("d", "/reports/spending")).data;
    assert.equal(locked.groupsBeingChecked, 1);
    assert.ok(!locked.items.some((i) => i.groupId === g.id));
    await reconcile(g.id).catch(() => null);
  });
});
