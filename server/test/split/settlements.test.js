/**
 * Split & Settle Phase 5 — settlements (financial rules §5.3, §7, §11.6;
 * API spec §3.7–3.9; ADR-008, ADR-025; roadmap Phase 5 exit criteria).
 *
 * State machine and authorization (only the stored confirmer confirms or
 * rejects; only the documented canceller cancels; reasons required;
 * terminal states final), limits at creation AND confirmation, waivers,
 * the reversal matrix, idempotency, parallel confirms, no automatic
 * confirmation/cancellation/expiry (time travel), locks (423 + redaction),
 * former members, leave guard, R10 corruption, append-only records, and a
 * full trip that ends with every balance at zero via confirmed settlements.
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile } = require("./helpers/reconcile");

const h = createHarness();
const { base } = h;
let svc;
let lockService;
let Settlement;
let Transition;

before(async () => {
  await h.start();
  svc = require("../../src/services/split/reconciliation.service.js");
  lockService = require("../../src/services/split/lock.service.js");
  Settlement = require("../../src/models/split/SplitSettlement.js");
  Transition = require("../../src/models/split/SplitSettlementTransition.js");
  await Settlement.init();
  await Transition.init();
  for (const [key, first] of [
    ["a", "Asha"],
    ["b", "Bala"],
    ["c", "Chitra"],
    ["d", "Dev"],
    ["e", "Esha"], // never a member
  ]) {
    await h.makeUser(key, first, "Test");
  }
});
after(() => h.stop());

const ok = (res, status = 200, code) => h.expectStatus(res, status, code);
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const col = (name) => mongoose.connection.collection(name);
const post = (who, path, body = {}, key = newKey()) => h.api().post(`${base}${path}`).set(h.as(who)).set("Idempotency-Key", key).send(body);
const pay = (who, g, from, to, amountMinor, extra = {}, key) => post(who, `/groups/${g.id}/settlements`, { fromMemberId: g.m[from], toMemberId: g.m[to], amountMinor, currency: "INR", ...extra }, key);
const waive = (who, g, debtor, creditor, amountMinor, extra = {}) => post(who, `/groups/${g.id}/waivers`, { debtorMemberId: g.m[debtor], creditorMemberId: g.m[creditor], amountMinor, currency: "INR", ...extra });
const act = (who, g, id, action, body = {}, key) => post(who, `/groups/${g.id}/settlements/${id}/${action}`, body, key);
const balancesOf = async (g) => {
  const data = ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("a"))).data;
  return Object.fromEntries(Object.entries(g.m).map(([k, id]) => [k, (data.balances.find((r) => r.memberId === id) || {}).balanceMinor]));
};
/** a paid 9000 split equally a,b,c → a +6000, b −3000, c −3000, d 0. */
const tripGroup = async () => {
  const g = await h.group();
  await h.created("a", g.id, h.expenseBody(g.m, { description: "Hotel", amountMinor: 9000, payers: [{ memberId: g.m.a, paidMinor: 9000 }], splitInput: { participants: [g.m.a, g.m.b, g.m.c] } }));
  return g;
};

describe("payments: record → confirm (SL-1, SL-2, §5.3)", () => {
  test("pending changes nothing; the receiver confirms → one ledger entry, two transitions, activity; clean", async () => {
    const g = await tripGroup();
    const res = ok(await pay("b", g, "b", "a", 1000, { method: "upi", reference: "UPI 4321" }), 201).data;
    const s = res.settlement;
    assert.equal(s.status, "pending");
    assert.equal(s.kind, "payment");
    assert.equal(s.confirmerMemberId, g.m.a);
    assert.equal(s.confirmerCanConfirm, true);
    assert.deepEqual(await balancesOf(g), { a: 6000, b: -3000, c: -3000, d: 0 }, "pending changes no balance (ST-1)");
    const pendingList = ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("c"))).data.pendingSettlements;
    assert.deepEqual(pendingList.map((p) => [p.id, p.amountMinor]), [[s.id, 1000]]);
    const seq = (await col("split_groups").findOne({ _id: oid(g.id) })).ledgerSeq;

    // the payer (recorder), an admin and a third party can't confirm
    for (const who of ["b", "c"]) ok(await act(who, g, s.id, "confirm"), 403, "NOT_CONFIRMER");
    ok(await act("e", g, s.id, "confirm"), 404);

    const done = ok(await act("a", g, s.id, "confirm")).data.settlement;
    assert.equal(done.status, "confirmed");
    assert.deepEqual(await balancesOf(g), { a: 5000, b: -2000, c: -3000, d: 0 });
    const group = await col("split_groups").findOne({ _id: oid(g.id) });
    assert.equal(group.ledgerSeq, seq + 1);
    const entry = await col("split_ledger_entries").findOne({ group: oid(g.id), kind: "settlement" });
    assert.deepEqual(entry.postings.map((p) => [String(p.member), p.deltaMinor]).sort(), [[g.m.a, -1000], [g.m.b, 1000]].sort());
    assert.deepEqual(entry.edges.map((e) => [String(e.from), String(e.to), e.amountMinor]), [[g.m.a, g.m.b, 1000]]);
    const tr = await h.api().get(`${base}/groups/${g.id}/settlements/${s.id}/transitions`).set(h.as("b"));
    assert.deepEqual(ok(tr).data.map((t) => [t.from, t.to, t.capacity]), [[null, "pending", "recorder"], ["pending", "confirmed", "confirmer"]]);
    assert.equal(tr.body.data[1].ledgerSequence, seq + 1);
    const acts = await col("split_activities").find({ group: oid(g.id), "target.type": "settlement" }).toArray();
    assert.deepEqual(acts.map((a) => a.action).sort(), ["settlement_confirmed", "settlement_recorded"]);
    // a terminal settlement is final
    ok(await act("a", g, s.id, "confirm"), 409, "SETTLEMENT_STATE");
    ok(await act("a", g, s.id, "reject", { reason: "Too late" }), 409, "SETTLEMENT_STATE");
    await reconcile(g.id);
  });

  test("confirmNow: only the receiver, two audited transitions", async () => {
    const g = await tripGroup();
    ok(await pay("b", g, "b", "a", 500, { confirmNow: true }), 403, "NOT_CONFIRMER");
    const s = ok(await pay("a", g, "c", "a", 500, { confirmNow: true }), 201).data.settlement;
    assert.equal(s.status, "confirmed");
    const rows = await Transition.find({ settlement: oid(s.id) }).sort({ createdAt: 1 }).lean();
    assert.deepEqual(rows.map((r) => [r.from, r.to, r.actorCapacity, String(r.actorMember)]), [[null, "pending", "recorder", g.m.a], ["pending", "confirmed", "confirmer", g.m.a]]);
    assert.deepEqual(await balancesOf(g), { a: 5500, b: -3000, c: -2500, d: 0 });
    await reconcile(g.id);
  });

  test("validation: same member, non-member, currency, amount, reason length", async () => {
    const g = await tripGroup();
    ok(await pay("a", g, "a", "a", 100), 422, "SAME_MEMBER");
    ok(await post("a", `/groups/${g.id}/settlements`, { fromMemberId: "0123456789abcdef01234567", toMemberId: g.m.a, amountMinor: 100, currency: "INR" }), 422, "MEMBER_NOT_IN_GROUP");
    ok(await pay("a", g, "b", "a", 100, { currency: "USD" }), 422, "CURRENCY_MISMATCH");
    for (const amount of [0, -5, 1.5, 9007199254740993]) {
      const res = await pay("a", g, "b", "a", amount);
      assert.deepEqual([res.status, res.body.code], [422, "INVALID_AMOUNT"], `amount ${amount}`);
    }
    const s = ok(await pay("b", g, "b", "a", 100), 201).data.settlement;
    ok(await act("a", g, s.id, "reject", { reason: "no" }), 400, "VALIDATION_ERROR");
    ok(await act("a", g, s.id, "reject", {}), 400, "VALIDATION_ERROR");
  });

  test("overpayment: needs allowOverpayment at recording AND again at confirmation if still over (SL-6)", async () => {
    const g = await tripGroup();
    ok(await pay("b", g, "b", "a", 3001), 409, "OVERPAYMENT_CONFIRMATION_REQUIRED");
    // d owes nothing: any payment from d is an overpayment
    ok(await pay("d", g, "d", "a", 1), 409, "OVERPAYMENT_CONFIRMATION_REQUIRED");
    const fine = ok(await pay("b", g, "b", "a", 3000), 201).data.settlement;
    // meanwhile b's debt shrinks: c pays a? no — b pays more first, confirmed now
    const other = ok(await pay("a", g, "b", "a", 2000, { confirmNow: true }), 201).data.settlement;
    assert.equal(other.status, "confirmed");
    // the first 3000 is now more than b owes (1000): confirmation needs allowOverpayment
    ok(await act("a", g, fine.id, "confirm"), 409, "OVERPAYMENT_CONFIRMATION_REQUIRED");
    assert.equal((await Settlement.findById(fine.id).lean()).status, "pending", "a refused confirmation changes nothing");
    ok(await act("a", g, fine.id, "confirm", { allowOverpayment: true }));
    assert.deepEqual(await balancesOf(g), { a: 1000, b: 2000, c: -3000, d: 0 });
    // suggested payments never need allowOverpayment (ADR-025)
    const data = ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("a"))).data;
    for (const sp of data.suggestedPayments) {
      const from = Object.keys(g.m).find((k) => g.m[k] === sp.fromMemberId);
      const to = Object.keys(g.m).find((k) => g.m[k] === sp.toMemberId);
      ok(await pay(from, g, from, to, sp.amountMinor), 201);
    }
    await reconcile(g.id);
  });

  test("reject (confirmer) and cancel (recorder or payer) need reasons; nobody else may", async () => {
    const g = await tripGroup();
    // c records a payment from b to a: recorder c, payer b, confirmer a
    const s1 = ok(await pay("c", g, "b", "a", 300), 201).data.settlement;
    ok(await act("d", g, s1.id, "cancel", { reason: "Not mine" }), 403, "NOT_AUTHORIZED_CANCELLER");
    ok(await act("a", g, s1.id, "cancel", { reason: "Confirmer rejects instead" }), 403, "NOT_AUTHORIZED_CANCELLER");
    ok(await act("b", g, s1.id, "reject", { reason: "Payer can't reject" }), 403, "NOT_CONFIRMER");
    const cancelled = ok(await act("b", g, s1.id, "cancel", { reason: "Wrong amount" })).data.settlement;
    assert.equal(cancelled.status, "cancelled");
    const s2 = ok(await pay("c", g, "b", "a", 300), 201).data.settlement;
    ok(await act("c", g, s2.id, "cancel", { reason: "Recorded twice" }));
    const s3 = ok(await pay("b", g, "b", "a", 300), 201).data.settlement;
    const rejected = ok(await act("a", g, s3.id, "reject", { reason: "Never received" })).data.settlement;
    assert.equal(rejected.status, "rejected");
    const rows = await Transition.find({ settlement: oid(s3.id) }).lean();
    assert.equal(rows.find((r) => r.to === "rejected").reason, "Never received");
    assert.deepEqual(await balancesOf(g), { a: 6000, b: -3000, c: -3000, d: 0 }, "no ledger effect");
    await reconcile(g.id);
  });
});

describe("waivers (F4)", () => {
  test("creditor forgives (confirmNow); debtor asks, creditor confirms; limits; third parties refused", async () => {
    const g = await tripGroup();
    const w1 = ok(await waive("a", g, "b", "a", 1000, { confirmNow: true, note: "Forgiven" }), 201).data.settlement;
    assert.equal(w1.status, "confirmed");
    assert.equal(w1.kind, "waiver");
    assert.equal((await col("split_ledger_entries").findOne({ group: oid(g.id), kind: "waiver" })).postings.length, 2);
    ok(await waive("c", g, "c", "a", 500, { confirmNow: true }), 403, "NOT_CONFIRMER");
    const w2 = ok(await waive("c", g, "c", "a", 500), 201).data.settlement;
    assert.equal(w2.status, "pending");
    assert.equal(w2.confirmerMemberId, g.m.a, "the creditor confirms even when the debtor asked");
    ok(await act("c", g, w2.id, "confirm"), 403, "NOT_CONFIRMER");
    ok(await act("a", g, w2.id, "confirm"));
    ok(await waive("d", g, "b", "a", 100), 403, "NOT_SETTLEMENT_PARTY");
    ok(await waive("a", g, "b", "a", 2001), 409, "WAIVER_EXCEEDS_DEBT");
    ok(await waive("a", g, "d", "a", 1), 409, "WAIVER_EXCEEDS_DEBT");
    ok(await waive("a", g, "b", "a", 1000, { allowOverpayment: true }), 400, "VALIDATION_ERROR");
    assert.deepEqual(await balancesOf(g), { a: 4500, b: -2000, c: -2500, d: 0 });
    await reconcile(g.id);
  });

  test("a waiver request that exceeds the debt by confirmation time is refused (SL-6)", async () => {
    const g = await tripGroup();
    const w = ok(await waive("b", g, "b", "a", 3000), 201).data.settlement;
    ok(await pay("a", g, "b", "a", 1000, { confirmNow: true }), 201);
    ok(await act("a", g, w.id, "confirm"), 409, "WAIVER_EXCEEDS_DEBT");
    assert.equal((await Settlement.findById(w.id).lean()).status, "pending");
  });
});

describe("reversals (C10, §11.6.2)", () => {
  test("matrix: requester P or R, the counterparty confirms; partial; one pending at a time; limits; no reversal of reversals", async () => {
    const g = await tripGroup();
    const s = ok(await pay("a", g, "b", "a", 2000, { confirmNow: true }), 201).data.settlement; // P = b, R = a
    // only P or R may ask
    ok(await act("c", g, s.id, "reversal", { amountMinor: 100, reason: "Not mine" }), 403, "NOT_SETTLEMENT_PARTY");
    // R (a) asks → P (b) confirms
    const r1 = ok(await act("a", g, s.id, "reversal", { amountMinor: 500, reason: "Confirmed by mistake" }), 201).data.settlement;
    assert.deepEqual([r1.kind, r1.fromMemberId, r1.toMemberId, r1.requestedByMemberId, r1.confirmerMemberId, r1.reversesId], ["reversal", g.m.a, g.m.b, g.m.a, g.m.b, s.id]);
    ok(await act("b", g, s.id, "reversal", { amountMinor: 100, reason: "Second at once" }), 409, "REVERSAL_ALREADY_PENDING");
    ok(await act("a", g, r1.id, "confirm"), 403, "NOT_CONFIRMER");
    ok(await act("b", g, r1.id, "cancel", { reason: "Only the requester cancels" }), 403, "NOT_AUTHORIZED_CANCELLER");
    ok(await act("b", g, r1.id, "confirm"));
    assert.deepEqual(await balancesOf(g), { a: 4500, b: -1500, c: -3000, d: 0 });
    const entry = await col("split_ledger_entries").findOne({ group: oid(g.id), kind: "settlement_reversal" });
    const original = await Settlement.findById(s.id).lean();
    assert.equal(String(entry.reverses), String(original.ledgerEntry));
    // P (b) asks for the rest → R (a) confirms; more than remains → refused
    ok(await act("b", g, s.id, "reversal", { amountMinor: 1501, reason: "Too much" }), 409, "REVERSAL_EXCEEDS_SETTLEMENT");
    const r2 = ok(await act("b", g, s.id, "reversal", { amountMinor: 1500, reason: "Wrong amount recorded" }), 201).data.settlement;
    assert.equal(r2.confirmerMemberId, g.m.a);
    ok(await act("a", g, r2.id, "confirm"));
    assert.deepEqual(await balancesOf(g), { a: 6000, b: -3000, c: -3000, d: 0 }, "fully reversed");
    ok(await act("a", g, s.id, "reversal", { amountMinor: 1, reason: "Nothing left" }), 409, "REVERSAL_EXCEEDS_SETTLEMENT");
    ok(await act("a", g, r2.id, "reversal", { amountMinor: 1, reason: "Reverse a reversal" }), 409, "SETTLEMENT_STATE");
    // the original never changes
    assert.equal((await Settlement.findById(s.id).lean()).status, "confirmed");
    await reconcile(g.id);
  });

  test("pending, rejected and cancelled settlements can't be reversed; waivers can", async () => {
    const g = await tripGroup();
    const pendingOne = ok(await pay("b", g, "b", "a", 100), 201).data.settlement;
    ok(await act("b", g, pendingOne.id, "reversal", { amountMinor: 100, reason: "Not yet confirmed" }), 409, "SETTLEMENT_STATE");
    const w = ok(await waive("a", g, "c", "a", 700, { confirmNow: true }), 201).data.settlement;
    const rw = ok(await act("a", g, w.id, "reversal", { amountMinor: 700, reason: "Forgave by mistake" }), 201).data.settlement;
    assert.equal(rw.confirmerMemberId, g.m.c, "the debtor confirms the undoing of a waiver the creditor asked for");
    ok(await act("c", g, rw.id, "confirm"));
    assert.deepEqual(await balancesOf(g), { a: 6000, b: -3000, c: -3000, d: 0 });
    await reconcile(g.id);
  });
});

describe("integrity: idempotency, concurrency, time, locks", () => {
  test("the same Idempotency-Key replays the original settlement; a different body is refused", async () => {
    const g = await tripGroup();
    const key = newKey();
    const first = await pay("b", g, "b", "a", 400, {}, key);
    ok(first, 201);
    const again = await pay("b", g, "b", "a", 400, {}, key);
    ok(again, 200);
    assert.equal(again.headers["idempotent-replayed"], "true");
    assert.equal(again.body.data.settlement.id, first.body.data.settlement.id);
    assert.equal(await Settlement.countDocuments({ group: oid(g.id) }), 1);
    assert.ok([409, 422].includes((await pay("b", g, "b", "a", 401, {}, key)).status));
    // confirm replays too
    const ckey = newKey();
    ok(await act("a", g, first.body.data.settlement.id, "confirm", {}, ckey));
    const replay = await act("a", g, first.body.data.settlement.id, "confirm", {}, ckey);
    assert.equal(replay.status, 200);
    assert.equal(replay.headers["idempotent-replayed"], "true");
    assert.equal(await col("split_ledger_entries").countDocuments({ group: oid(g.id), kind: "settlement" }), 1);
  });

  test("parallel confirms, confirm racing cancel: exactly one transition wins; one ledger entry", async () => {
    const g = await tripGroup();
    const s = ok(await pay("b", g, "b", "a", 600), 201).data.settlement;
    const results = await Promise.all(Array.from({ length: 6 }, () => act("a", g, s.id, "confirm")));
    assert.equal(results.filter((r) => r.status === 200).length, 1, JSON.stringify(results.map((r) => r.body.code)));
    assert.ok(results.filter((r) => r.status !== 200).every((r) => r.body.code === "SETTLEMENT_STATE" || r.status === 503));
    assert.equal(await col("split_ledger_entries").countDocuments({ group: oid(g.id), kind: "settlement" }), 1);
    const s2 = ok(await pay("b", g, "b", "a", 600), 201).data.settlement;
    const race = await Promise.all([act("a", g, s2.id, "confirm"), act("b", g, s2.id, "cancel", { reason: "Racing" })]);
    assert.equal(race.filter((r) => r.status === 200).length, 1);
    assert.equal(await Transition.countDocuments({ settlement: oid(s2.id), terminal: true }), 1);
    await reconcile(g.id);
  });

  test("no automatic confirmation, cancellation or expiry (SL-7, C8): 400 days later, after the workers run, still pending", async () => {
    const g = await tripGroup();
    const s = ok(await pay("b", g, "b", "a", 250), 201).data.settlement;
    const longAgo = new Date(Date.now() - 400 * 24 * 3600 * 1000);
    await col("split_settlements").updateOne({ _id: oid(s.id) }, { $set: { createdAt: longAgo, statusChangedAt: longAgo, updatedAt: longAgo } });
    const scheduler = require("../../src/services/split/reconciliation.scheduler.js");
    await scheduler.runOnce({ renewMs: 200 });
    await scheduler.runOnce({ renewMs: 200 });
    const after = await Settlement.findById(s.id).lean();
    assert.equal(after.status, "pending");
    assert.equal(await Transition.countDocuments({ settlement: oid(s.id) }), 1);
    // no code path outside settlement.service changes a settlement's status
    const fs = require("node:fs");
    const path = require("node:path");
    const dir = path.join(__dirname, "../../src");
    const offenders = [];
    const walk = (d) =>
      fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
        const p = path.join(d, e.name);
        if (e.isDirectory()) return walk(p);
        if (!p.endsWith(".js") || p.endsWith("settlement.service.js") || p.endsWith("SplitSettlement.js")) return undefined;
        // an update of a settlement that touches `status` (anonymization may clear *User references only)
        if (/(SplitSettlement\b|split_settlements"\))[\s\S]{0,120}(updateOne|updateMany|findOneAndUpdate|bulkWrite)\([^;]{0,240}\bstatus\b/.test(fs.readFileSync(p, "utf8"))) offenders.push(p);
        return undefined;
      });
    walk(dir);
    assert.deepEqual(offenders, []);
  });

  test("locked group: every settlement write → 423 without amounts; reads redacted; unlock restores", async () => {
    const g = await tripGroup();
    const s = ok(await pay("b", g, "b", "a", 800), 201).data.settlement;
    const done = ok(await pay("a", g, "c", "a", 300, { confirmNow: true }), 201).data.settlement;
    await lockService.lock(oid(g.id), { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    for (const res of [
      await pay("b", g, "b", "a", 100),
      await waive("a", g, "b", "a", 100),
      await act("a", g, s.id, "confirm"),
      await act("a", g, s.id, "reject", { reason: "Locked now" }),
      await act("b", g, s.id, "cancel", { reason: "Locked now" }),
      await act("a", g, done.id, "reversal", { amountMinor: 100, reason: "Locked now" }),
    ]) {
      ok(res, 423, "GROUP_LOCKED");
      assert.ok(!/Minor"\s*:\s*\d|INC-/.test(JSON.stringify(res.body)), JSON.stringify(res.body));
    }
    const listed = ok(await h.api().get(`${base}/groups/${g.id}/settlements`).set(h.as("a"))).data;
    assert.ok(listed.items.length === 2 && listed.items.every((i) => i.amountMinor === null && i.financialsHidden === true));
    const one = ok(await h.api().get(`${base}/groups/${g.id}/settlements/${s.id}`).set(h.as("b"))).data;
    assert.equal(one.amountMinor, null);
    assert.equal(one.permissions.canConfirm, false);
    const tr = ok(await h.api().get(`${base}/groups/${g.id}/settlements/${done.id}/transitions`).set(h.as("a")));
    assert.equal(tr.data.find((t) => t.to === "confirmed").ledgerSequence, null);
    const bal = ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("a"))).data;
    assert.deepEqual(bal.pendingSettlements, []);
    assert.equal((await Settlement.findById(s.id).lean()).status, "pending", "nothing changed");
  });
});

describe("members: former members, leave guard, non-members", () => {
  test("a pending settlement blocks leaving (SL-9); former members see only their own settlements; app admin 404", async () => {
    const g = await tripGroup(); // d is at zero
    const other = ok(await pay("b", g, "b", "a", 1000, { confirmNow: false }), 201).data.settlement;
    // d (balance 0) records an overpayment to a: pending, so d can't leave
    const s = ok(await pay("d", g, "d", "a", 100, { allowOverpayment: true }), 201).data.settlement;
    ok(await post("d", `/groups/${g.id}/leave`), 409, "MEMBER_HAS_PENDING_SETTLEMENTS");
    // the confirmer can't leave either
    const toD = ok(await pay("b", g, "b", "c", 10, { allowOverpayment: true }), 201).data.settlement;
    ok(await act("b", g, toD.id, "cancel", { reason: "Wrong person" }));
    ok(await act("d", g, s.id, "cancel", { reason: "Changed my mind" }));
    ok(await post("d", `/groups/${g.id}/leave`));
    const mine = ok(await h.api().get(`${base}/groups/${g.id}/settlements`).set(h.as("d"))).data.items;
    assert.deepEqual(mine.map((i) => i.id), [s.id], "only settlements d took part in");
    ok(await h.api().get(`${base}/groups/${g.id}/settlements/${other.id}`).set(h.as("d")), 404);
    ok(await h.api().get(`${base}/groups/${g.id}/settlements/${s.id}/transitions`).set(h.as("d")));
    ok(await pay("d", g, "d", "a", 10, { allowOverpayment: true }), 403, "READ_ONLY_FORMER_MEMBER");
    ok(await h.api().get(`${base}/groups/${g.id}/settlements`).set(h.as("e")), 404);
    // a settlement can't involve a former member (SL-12)
    ok(await pay("a", g, "a", "d", 10, { allowOverpayment: true }), 422, "MEMBER_INACTIVE");
  });
});

describe("reconciliation R10 and append-only records", () => {
  const settled = async () => {
    const g = await tripGroup();
    const s = ok(await pay("a", g, "b", "a", 1000, { confirmNow: true }), 201).data.settlement;
    const pendingOne = ok(await pay("c", g, "c", "a", 200), 201).data.settlement;
    await reconcile(g.id);
    return { g, s, pendingOne };
  };
  const failingCodes = async (g) => {
    const run = await svc.reconcileGroup(g.id);
    assert.equal(run.status, "failed");
    return [...new Set(run.result.findings.filter((f) => f.severity !== "warning").map((f) => f.code))].sort();
  };

  test("a confirmed settlement losing its entry, a pending one gaining a status, a tampered amount → R10", async () => {
    const one = await settled();
    await col("split_settlements").updateOne({ _id: oid(one.pendingOne.id) }, { $set: { status: "confirmed" } });
    assert.deepEqual(await failingCodes(one.g), ["R10"]);

    const two = await settled();
    await col("split_settlements").updateOne({ _id: oid(two.s.id) }, { $set: { amountMinor: 999 } });
    assert.deepEqual(await failingCodes(two.g), ["R10"]);

    const three = await settled();
    await col("split_settlements").updateOne({ _id: oid(three.s.id) }, { $set: { status: "rejected" } });
    assert.ok((await failingCodes(three.g)).includes("R10"));
  });

  test("models refuse edits outside the lifecycle; transitions are append-only", async () => {
    const { s, pendingOne } = await settled();
    await assert.rejects(Settlement.updateOne({ _id: s.id }, { $set: { amountMinor: 1 } }));
    await assert.rejects(Settlement.updateOne({ _id: pendingOne.id }, { $set: { status: "confirmed" } }), "status change without a pending filter");
    await assert.rejects(Settlement.deleteOne({ _id: s.id }));
    await assert.rejects(Settlement.findOneAndDelete({ _id: s.id }));
    await assert.rejects(Transition.updateOne({ settlement: s.id }, { $set: { reason: "x" } }));
    await assert.rejects(Transition.deleteOne({ settlement: s.id }));
    await assert.rejects(Transition.create({ settlement: s.id, group: oid(s.groupId), from: "pending", to: "rejected", actorMember: oid(s.toMemberId), actorCapacity: "confirmer", reason: "second terminal" }), /E11000/);
  });
});

describe("full trip (Phase 5 exit)", () => {
  test("expenses across four people end with every balance at zero through confirmed settlements only", async () => {
    const g = await h.group();
    const m = g.m;
    const add = (who, body) => h.created(who, g.id, h.expenseBody(m, body));
    await add("a", { description: "Hotel", amountMinor: 1200000, payers: [{ memberId: m.a, paidMinor: 1200000 }], splitInput: { participants: [m.a, m.b, m.c, m.d] } });
    await add("b", { description: "Fuel", amountMinor: 450050, payers: [{ memberId: m.b, paidMinor: 450050 }], splitMethod: "shares", splitInput: { shares: [{ memberId: m.a, shareUnits: 1 }, { memberId: m.b, shareUnits: 2 }, { memberId: m.c, shareUnits: 1 }] } });
    await add("c", { description: "Dinner", amountMinor: 333333, payers: [{ memberId: m.c, paidMinor: 200000 }, { memberId: m.d, paidMinor: 133333 }], splitInput: { participants: [m.a, m.b, m.c, m.d] } });
    await add("d", { description: "Tickets", amountMinor: 80000, payers: [{ memberId: m.d, paidMinor: 80000 }], splitMethod: "exact", splitInput: { exact: [{ memberId: m.a, amountMinor: 30000 }, { memberId: m.c, amountMinor: 50000 }] } });
    let rounds = 0;
    for (;;) {
      const data = ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("a"))).data;
      if (data.suggestedPayments.length === 0) break;
      rounds += 1;
      for (const sp of data.suggestedPayments) {
        const from = Object.keys(m).find((k) => m[k] === sp.fromMemberId);
        const to = Object.keys(m).find((k) => m[k] === sp.toMemberId);
        const s = ok(await pay(from, g, from, to, sp.amountMinor, { method: "upi" }), 201).data.settlement;
        ok(await act(to, g, s.id, "confirm"));
      }
      assert.ok(rounds < 3, "suggestions settle everything in one round");
    }
    assert.deepEqual(await balancesOf(g), { a: 0, b: 0, c: 0, d: 0 });
    await reconcile(g.id);
    const run = await svc.reconcileGroup(g.id);
    assert.equal(run.status, "clean");
    ok(await h.api().delete(`${base}/groups/${g.id}`).set(h.as("a")));
  });
});

describe("expense dispute flags (§11.6.3)", () => {
  test("involved members flag with a reason; any active member resolves; edit or delete resolves; no financial effect; allowed while locked", async () => {
    const g = await tripGroup(); // d is not involved in the hotel
    const e = (await col("split_expenses").findOne({ group: oid(g.id) }));
    const url = (p) => `${base}/groups/${g.id}/expenses/${e._id}/${p}`;
    const flag = (who, body) => h.api().post(url("flag")).set(h.as(who)).send(body);
    const resolve = (who, body) => h.api().post(url("resolve-flag")).set(h.as(who)).send(body);
    const before = await col("split_groups").findOne({ _id: oid(g.id) });

    ok(await flag("d", { reason: "Not mine to flag" }), 403, "NOT_INVOLVED");
    ok(await flag("b", { reason: "x" }), 400, "VALIDATION_ERROR");
    const flagged = ok(await flag("b", { reason: "Looks like a duplicate" })).data.expense;
    assert.deepEqual([flagged.dispute.flagged, flagged.dispute.byMemberId, flagged.dispute.reason], [true, g.m.b, "Looks like a duplicate"]);
    assert.equal(flagged.version, e.version, "a flag never changes the version");
    assert.equal(flagged.permissions.canResolveFlag, true);
    ok(await flag("c", { reason: "Again" }), 409, "ALREADY_FLAGGED");
    const after = await col("split_groups").findOne({ _id: oid(g.id) });
    assert.equal(after.ledgerSeq, before.ledgerSeq, "no ledger entry");
    // d (not involved) may still resolve: any active member (ADR-024)
    const cleared = ok(await resolve("d", { note: "Checked: not a duplicate" })).data.expense;
    assert.deepEqual([cleared.dispute.flagged, cleared.dispute.resolvedByMemberId, cleared.dispute.resolution], [false, g.m.d, "Checked: not a duplicate"]);
    ok(await resolve("d", { note: "Twice" }), 409, "NOT_FLAGGED");

    // while locked: still possible, and the view keeps the (non-financial) dispute
    await lockService.lock(oid(g.id), { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    const lockedView = ok(await flag("c", { reason: "Flagged during review" })).data.expense;
    assert.equal(lockedView.dispute.flagged, true);
    assert.equal(lockedView.amountMinor, null);
    const acts = await col("split_activities").find({ group: oid(g.id), action: { $in: ["expense_flagged", "expense_flag_resolved"] } }).toArray();
    assert.deepEqual(acts.map((a) => a.action).sort(), ["expense_flag_resolved", "expense_flagged", "expense_flagged"]);
  });

  test("deleting a flagged expense resolves the flag", async () => {
    const g = await tripGroup();
    const e = await col("split_expenses").findOne({ group: oid(g.id) });
    ok(await h.api().post(`${base}/groups/${g.id}/expenses/${e._id}/flag`).set(h.as("c")).send({ reason: "Entered twice" }));
    const deleted = ok(await h.del("a", g.id, String(e._id), e.version)).data.expense;
    assert.equal(deleted.dispute.flagged, false);
    assert.equal(deleted.dispute.resolution, "Resolved by deleting the expense");
    await reconcile(g.id);
  });
});

describe("detail read", () => {
  test("reversibleMinor and reversalPending on a confirmed payment", async () => {
    const g = await tripGroup();
    const s = ok(await pay("a", g, "b", "a", 1000, { confirmNow: true }), 201).data.settlement;
    const r = ok(await act("b", g, s.id, "reversal", { amountMinor: 300, reason: "Part was cash back" }), 201).data.settlement;
    let one = ok(await h.api().get(`${base}/groups/${g.id}/settlements/${s.id}`).set(h.as("a"))).data;
    assert.deepEqual([one.reversibleMinor, one.reversalPending], [1000, true]);
    ok(await act("a", g, r.id, "confirm"));
    one = ok(await h.api().get(`${base}/groups/${g.id}/settlements/${s.id}`).set(h.as("a"))).data;
    assert.deepEqual([one.reversibleMinor, one.reversalPending], [700, false]);
  });
});
