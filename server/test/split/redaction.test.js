/**
 * Split & Settle Phase 4, Step 4.2 — financial redaction while a group is
 * locked or unverified (R7 strict, S5, S6; phase-4 plan §6.2, §10).
 *
 * One locked group holds every kind of expense (all five split methods,
 * multiple payers, itemized adjustments, receipts, edits, a deleted
 * expense) and a former member. Every Split & Settle route is called by
 * an active and a former member, including idempotent replays, and every
 * response is scanned recursively for any figure. Stored documents must
 * be byte-identical before and after; unlocking brings the figures back.
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile } = require("./helpers/reconcile");
const img = require("./helpers/images");

const h = createHarness();
const { base } = h;
let lockService, expenseService, ledgerService, redaction, SplitError, SplitLedgerEntry;

before(async () => {
  await h.start();
  await img.prepare();
  lockService = require("../../src/services/split/lock.service.js");
  expenseService = require("../../src/services/split/expense.service.js");
  redaction = require("../../src/services/split/redaction.js");
  ledgerService = require("../../src/services/split/ledger.service.js");
  SplitLedgerEntry = require("../../src/models/split/SplitLedgerEntry.js");
  ({ SplitError } = require("../../src/utils/split/SplitError.js"));
  for (const [key, first] of [
    ["a", "Asha"],
    ["b", "Bala"],
    ["c", "Chitra"],
    ["d", "Dev"],
    ["e", "Esha"],
    ["z", "Zed"], // never a member of the fixture group
  ]) {
    await h.makeUser(key, first, "Test");
  }
});

after(() => h.stop());

const ok = (res, status = 200, code) => h.expectStatus(res, status, code);
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const db = () => mongoose.connection;

const AMOUNT_KEY = /(Minor|^bps|^shareUnits)$/;

/**
 * Every place a figure could hide: numbers under amount-like keys, a
 * non-null `details` (itemized breakdown), a non-empty receipt list,
 * receipt sizes. Returns their paths.
 */
const figuresIn = (value, path = "$") => {
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((item, i) => found.push(...figuresIn(item, `${path}[${i}]`)));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      const p = `${path}.${k}`;
      if (AMOUNT_KEY.test(k) && v !== null && v !== undefined) found.push(p);
      else if (k === "details" && v !== null && typeof v === "object" && !("reason" in v)) found.push(p);
      else if (k === "receipts" && Array.isArray(v) && v.length > 0) found.push(p);
      else if (k === "size" && typeof v === "number") found.push(p);
      else found.push(...figuresIn(v, p));
    }
  }
  return found;
};

const assertNoFigures = (body, label) => {
  const paths = figuresIn(body);
  assert.deepEqual(paths, [], `${label}: figures found at ${paths.join(", ")}`);
  const text = JSON.stringify(body);
  assert.doesNotMatch(text, /INC-|op:ops|cache_drift|reconciliation_failed|ledger_invariant/, `${label}: internal lock data leaked`);
};

const NON_FINANCIAL = ["id", "description", "category", "expenseDate", "notes", "currency", "splitMethod", "status", "version", "createdByMember", "createdAt", "updatedAt", "deletedAt"];

/** The non-financial content of an expense view (member ids, labels, text). */
const skeleton = (e) => ({
  ...Object.fromEntries(NON_FINANCIAL.map((k) => [k, e[k]])),
  payers: e.payers.map((p) => p.memberId),
  shares: e.shares.map((s) => s.memberId),
  participants: e.splitInput.participants || null,
  exact: (e.splitInput.exact || []).map((x) => x.memberId),
  percent: (e.splitInput.percent || []).map((x) => x.memberId),
  sharesInput: (e.splitInput.shares || []).map((x) => x.memberId),
  items: (e.splitInput.items || []).map((x) => ({ label: x.label, consumers: x.consumers.map((c) => c.memberId) })),
  hasAdjustments: e.splitInput.adjustments !== undefined,
});

const rawState = async (groupId) => {
  const id = oid(groupId);
  const pick = async (name, sort = { _id: 1 }) =>
    JSON.stringify(await db().collection(name).find({ group: id }).sort(sort).toArray());
  return {
    expenses: await pick("split_expenses"),
    revisions: await pick("split_expense_revisions"),
    entries: await pick("split_ledger_entries", { sequence: 1 }),
    members: JSON.stringify((await db().collection("split_groups").findOne({ _id: id })).members),
  };
};

/** Declared type follows the bytes (the decoder refuses a mismatch). */
const imageType = (buffer) => {
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return { contentType: "image/jpeg", filename: "r.jpg" };
  if (buffer[0] === 0x89 && buffer[1] === 0x50) return { contentType: "image/png", filename: "r.png" };
  if (buffer.toString("latin1", 0, 4) === "RIFF") return { contentType: "image/webp", filename: "r.webp" };
  throw new Error("test fixture: unknown image type");
};

const upload = (who, groupId, expenseId, buffer, key = newKey()) =>
  h.api().post(`${base}/groups/${groupId}/expenses/${expenseId}/receipts`).set(h.as(who)).set("Idempotency-Key", key).attach("file", buffer, imageType(buffer));
const download = (who, groupId, expenseId, fileId) =>
  h
    .api()
    .get(`${base}/groups/${groupId}/expenses/${expenseId}/receipts/${fileId}`)
    .set(h.as(who))
    .buffer(true)
    .parse((res, done) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => done(null, Buffer.concat(chunks)));
    });
const leaveWith = (who, groupId, key) => h.api().post(`${base}/groups/${groupId}/leave`).set(h.as(who)).set("Idempotency-Key", key).send({});

/**
 * The fixture: group a (owner), b (admin), c, d, e. d takes part in two
 * expenses that net to zero and then leaves (former member).
 */
const buildFixture = async () => {
  const g = await h.group("a", ["b", "c", "d", "e"]);
  const { m } = g;
  const keys = {};
  const bodies = {
    equal: h.expenseBody(m, { description: "Equal", amountMinor: 100001, payers: [{ memberId: m.a, paidMinor: 60000 }, { memberId: m.b, paidMinor: 40001 }], splitInput: { participants: [m.a, m.b, m.c] } }),
    exact: h.expenseBody(m, { description: "Exact", notes: "Hotel deposit", amountMinor: 10000, payers: [{ memberId: m.c, paidMinor: 10000 }], splitMethod: "exact", splitInput: { exact: [{ memberId: m.a, amountMinor: 2500 }, { memberId: m.e, amountMinor: 7500 }] } }),
    percentage: h.expenseBody(m, { description: "Percent", amountMinor: 9999, payers: [{ memberId: m.e, paidMinor: 9999 }], splitMethod: "percentage", splitInput: { percent: [{ memberId: m.a, bps: 3333 }, { memberId: m.b, bps: 3333 }, { memberId: m.e, bps: 3334 }] } }),
    shares: h.expenseBody(m, { description: "Shares", category: "travel", amountMinor: 70000, payers: [{ memberId: m.e, paidMinor: 1 }, { memberId: m.b, paidMinor: 69999 }], splitMethod: "shares", splitInput: { shares: [{ memberId: m.a, shareUnits: 150 }, { memberId: m.c, shareUnits: 100 }, { memberId: m.e, shareUnits: 50 }] } }),
    itemized: h.expenseBody(m, {
      description: "Itemized",
      amountMinor: 141250,
      payers: [{ memberId: m.a, paidMinor: 100000 }, { memberId: m.b, paidMinor: 41250 }],
      splitMethod: "itemized",
      splitInput: {
        items: [
          { label: "Pizza", amountMinor: 60000, consumers: [{ memberId: m.a }, { memberId: m.b }] },
          { label: "Pasta", amountMinor: 35000, consumers: [{ memberId: m.c }] },
          { label: "Drinks", amountMinor: 30000, consumers: [{ memberId: m.a }, { memberId: m.e }, { memberId: m.c, shareUnits: 150 }] },
        ],
        adjustments: { taxMinor: 6250, serviceMinor: 500, tipMinor: 12000, discountMinor: 2500 },
      },
    }),
    dPays: h.expenseBody(m, { description: "D pays", amountMinor: 300, payers: [{ memberId: m.d, paidMinor: 300 }], splitInput: { participants: [m.a, m.d] } }),
    aPays: h.expenseBody(m, { description: "A pays", amountMinor: 300, payers: [{ memberId: m.a, paidMinor: 300 }], splitInput: { participants: [m.a, m.d] } }),
    doomed: h.expenseBody(m, { description: "Doomed", amountMinor: 4321, payers: [{ memberId: m.c, paidMinor: 4321 }], splitInput: { participants: [m.b, m.c] } }),
  };
  const ex = {};
  for (const [name, body] of Object.entries(bodies)) {
    keys[name] = newKey();
    ex[name] = ok(await h.create("a", g.id, body, keys[name]), 201).data.expense;
  }
  // an edit (two revisions), a delete and a restore with remembered keys
  keys.edit = newKey();
  const editBody = h.editable(ex.equal, { notes: "Edited once", amountMinor: 100002, payers: [{ memberId: m.a, paidMinor: 60000 }, { memberId: m.b, paidMinor: 40002 }] });
  ex.equal = ok(await h.edit("a", g.id, ex.equal.id, editBody, keys.edit)).data.expense;
  keys.delete = newKey();
  ex.doomed = ok(await h.del("a", g.id, ex.doomed.id, 1, keys.delete)).data.expense;
  // receipts on the itemized expense (one remembered key for the replay)
  keys.upload = newKey();
  ex.itemized = ok(await upload("a", g.id, ex.itemized.id, img.jpeg(), keys.upload), 201).data.expense;
  ex.itemized = ok(await upload("b", g.id, ex.itemized.id, img.png()), 201).data.expense;
  // Phase 5: settlements — confirmed and pending; two involving d, netting to zero before d leaves
  const settle = (who, path, body) => h.api().post(`${base}/groups/${g.id}${path}`).set(h.as(who)).set("Idempotency-Key", newKey()).send(body);
  const st = {};
  st.bPaysA = ok(await settle("a", "/settlements", { fromMemberId: m.b, toMemberId: m.a, amountMinor: 1000, currency: "INR", allowOverpayment: true, confirmNow: true }), 201).data.settlement;
  st.cPaysAPending = ok(await settle("c", "/settlements", { fromMemberId: m.c, toMemberId: m.a, amountMinor: 500, currency: "INR", allowOverpayment: true }), 201).data.settlement;
  st.dPaysA = ok(await settle("a", "/settlements", { fromMemberId: m.d, toMemberId: m.a, amountMinor: 10, currency: "INR", allowOverpayment: true, confirmNow: true }), 201).data.settlement;
  st.aPaysD = ok(await settle("d", "/settlements", { fromMemberId: m.a, toMemberId: m.d, amountMinor: 10, currency: "INR", allowOverpayment: true, confirmNow: true }), 201).data.settlement;
  ex.settlements = st;
  // d leaves with a zero balance
  keys.leave = newKey();
  ok(await leaveWith("d", g.id, keys.leave));
  return { g, m, bodies, editBody, keys, ex };
};

/** Every read route, per viewer. */
const readRoutes = (g, m, ex, viewer) => {
  const routes = [
    ["GET /groups", `${base}/groups`],
    ["GET /groups?include=former", `${base}/groups?include=former`],
    ["GET /groups/:id", `${base}/groups/${g.id}`],
    ["GET balances", `${base}/groups/${g.id}/balances`],
    ["GET balances?view=pairwise", `${base}/groups/${g.id}/balances?view=pairwise`],
    ["GET expenses", `${base}/groups/${g.id}/expenses`],
    ["GET expenses (deleted too)", `${base}/groups/${g.id}/expenses?includeDeleted=true`],
  ];
  const own = viewer === "d" ? m.d : m.b;
  routes.push(["GET own member balance", `${base}/groups/${g.id}/balances/${own}`]);
  const visible = viewer === "d" ? ["dPays", "aPays"] : Object.keys(ex);
  if (viewer !== "d") routes.push(["GET other member balance", `${base}/groups/${g.id}/balances/${m.a}`]);
  for (const name of visible.filter((n) => n !== "settlements")) {
    routes.push([`GET expense ${name}`, `${base}/groups/${g.id}/expenses/${ex[name].id}`]);
    routes.push([`GET revisions ${name}`, `${base}/groups/${g.id}/expenses/${ex[name].id}/revisions`]);
  }
  // Phase 5: settlement list, each visible settlement and its transitions
  routes.push(["GET settlements", `${base}/groups/${g.id}/settlements`]);
  routes.push(["GET settlements?status=pending", `${base}/groups/${g.id}/settlements?status=pending`]);
  const settlementNames = viewer === "d" ? ["dPaysA", "aPaysD"] : Object.keys(ex.settlements);
  for (const name of settlementNames) {
    routes.push([`GET settlement ${name}`, `${base}/groups/${g.id}/settlements/${ex.settlements[name].id}`]);
    routes.push([`GET transitions ${name}`, `${base}/groups/${g.id}/settlements/${ex.settlements[name].id}/transitions`]);
  }
  return routes;
};

/* ================================================================== */

describe("locked group: every response hides every amount (R7 strict, S6)", () => {
  let f;
  let before;
  const unlockedBodies = new Map();

  test("fixture: figures are visible while unlocked", async () => {
    f = await buildFixture();
    for (const viewer of ["b", "d"]) {
      for (const [label, url] of readRoutes(f.g, f.m, f.ex, viewer)) {
        const body = ok(await h.api().get(url).set(h.as(viewer))).data;
        unlockedBodies.set(`${viewer} ${label}`, body);
      }
    }
    const itemized = unlockedBodies.get("b GET expense itemized");
    assert.equal(itemized.financialsHidden, false);
    assert.equal(itemized.receipts.length, 2);
    assert.ok(itemized.details && Array.isArray(itemized.details.members));
    assert.ok(figuresIn(itemized).length > 10);
    await reconcile(f.g.id);
    before = await rawState(f.g.id);
    await lockService.lockGroup(f.g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1" });
  });

  test("every read route × active and former member: no figure anywhere; non-financial fields unchanged", async () => {
    for (const viewer of ["b", "d"]) {
      for (const [label, url] of readRoutes(f.g, f.m, f.ex, viewer)) {
        const res = ok(await h.api().get(url).set(h.as(viewer)));
        const data = res.data;
        assertNoFigures(data, `${viewer} ${label}`);
        const unlocked = unlockedBodies.get(`${viewer} ${label}`);
        if (label.startsWith("GET expense ")) {
          assert.equal(data.financialsHidden, true);
          assert.equal(data.receiptsHidden, true);
          assert.equal(data.receiptCount, unlocked.receipts.length);
          assert.deepEqual(skeleton(data), skeleton(unlocked), `${viewer} ${label}`);
          assert.deepEqual(data.permissions, unlocked.permissions);
        }
        if (label.startsWith("GET expenses")) {
          assert.equal(data.items.length, unlocked.items.length);
          data.items.forEach((item, i) => {
            assert.equal(item.financialsHidden, true);
            assert.deepEqual(skeleton(item), skeleton(unlocked.items[i]));
          });
        }
        if (label.startsWith("GET revisions")) {
          assert.equal(data.length, unlocked.length);
          data.forEach((rev, i) => {
            assert.equal(rev.financialsHidden, true);
            assert.equal(rev.snapshot.description, unlocked[i].snapshot.description);
            assert.deepEqual(rev.snapshot.payers.map((p) => p.memberId), unlocked[i].snapshot.payers.map((p) => p.memberId));
            assert.deepEqual([rev.action, rev.version, rev.actorMember], [unlocked[i].action, unlocked[i].version, unlocked[i].actorMember]);
          });
        }
        if (label === "GET balances" || label === "GET own member balance") {
          assert.equal(data.balanceStatus, "locked");
          assert.equal(data.financialLock.locked, true);
          assert.match(data.financialLock.reference, /^R-/);
        }
        if (label === "GET own member balance") {
          // history keeps what happened, without figures
          assert.equal(data.history.items.length, unlocked.history.items.length);
          assert.ok(data.history.items.every((x) => x.deltaMinor === null && x.runningBalanceMinor === null));
        }
      }
    }
  });

  test("nested expense fields per split method", async () => {
    const get = async (name) => ok(await h.api().get(`${base}/groups/${f.g.id}/expenses/${f.ex[name].id}`).set(h.as("b"))).data;
    const itemized = await get("itemized");
    assert.deepEqual(itemized.splitInput.adjustments, { taxMinor: null, serviceMinor: null, tipMinor: null, discountMinor: null });
    assert.deepEqual(itemized.splitInput.items.map((i) => [i.label, i.amountMinor]), [["Pizza", null], ["Pasta", null], ["Drinks", null]]);
    assert.ok(itemized.splitInput.items.flatMap((i) => i.consumers).every((c) => c.shareUnits === null && typeof c.memberId === "string"));
    assert.equal(itemized.details, null);
    assert.deepEqual(itemized.receipts, []);
    assert.deepEqual((await get("exact")).splitInput.exact.map((x) => x.amountMinor), [null, null]);
    assert.deepEqual((await get("percentage")).splitInput.percent.map((x) => x.bps), [null, null, null]);
    assert.deepEqual((await get("shares")).splitInput.shares.map((x) => x.shareUnits), [null, null, null]);
    const equal = await get("equal");
    assert.deepEqual(equal.splitInput.participants, unlockedBodies.get("b GET expense equal").splitInput.participants);
    assert.equal(equal.splitInput.participants.length, 3);
    assert.deepEqual(equal.payers, [{ memberId: f.m.a, paidMinor: null }, { memberId: f.m.b, paidMinor: null }]);
    assert.equal(equal.notes, "Edited once");
  });

  test("receipts: download and preview answer 423 without bytes; uploads continue and are redacted", async () => {
    const unlocked = unlockedBodies.get("b GET expense itemized");
    for (const receipt of unlocked.receipts) {
      for (const viewer of ["a", "b"]) {
        const res = await download(viewer, f.g.id, f.ex.itemized.id, receipt.id);
        assert.equal(res.status, 423);
        assert.notEqual(res.headers["content-type"], "image/jpeg");
        const body = JSON.parse(res.body.toString("utf8"));
        assert.equal(body.code, "GROUP_LOCKED");
        assertNoFigures(body, "receipt 423");
      }
    }
    // an active member who takes no part in the expense is refused with 423 as well
    assert.equal((await download("e", f.g.id, f.ex.itemized.id, unlocked.receipts[0].id)).status, 423);
    // a former member it doesn't involve and an outsider still get 404, never 423 (no existence oracle)
    assert.equal((await download("d", f.g.id, f.ex.itemized.id, unlocked.receipts[0].id)).status, 404);
    assert.equal((await download("z", f.g.id, f.ex.itemized.id, unlocked.receipts[0].id)).status, 404);
    const preview = ok(
      await h.api().post(`${base}/preview`).set(h.as("a")).send({ groupId: f.g.id, amountMinor: 100, currency: "INR", payers: [{ memberId: f.m.a, paidMinor: 100 }], splitMethod: "equal", splitInput: { participants: [f.m.a, f.m.b] } }),
      423,
      "GROUP_LOCKED"
    );
    assertNoFigures(preview, "preview 423");
    // receipts are not financial writes (FL-2): an upload is accepted, the response hides everything
    const uploaded = ok(await upload("c", f.g.id, f.ex.exact.id, img.webp()), 201).data;
    assertNoFigures(uploaded, "upload while locked");
    assert.equal(uploaded.expense.receiptCount, 1);
    // the stored itemized/exact amounts are unchanged; only a receipt was attached
  });

  test("money writes are refused with 423 bodies that carry no amounts", async () => {
    const { g, m, ex } = f;
    const refused = [
      await h.create("a", g.id, h.expenseBody(m, { description: "Blocked" })),
      await h.edit("a", g.id, ex.exact.id, h.editable(unlockedBodies.get("b GET expense exact"), { description: "x" })),
      await h.del("a", g.id, ex.exact.id, 1),
      await h.restore("a", g.id, ex.doomed.id, 2),
      await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("e")).set("Idempotency-Key", newKey()).send({}),
    ];
    for (const res of refused) {
      const body = ok(res, 423, "GROUP_LOCKED");
      assertNoFigures(body, `${res.req.method} ${res.req.path}`);
      assert.deepEqual(Object.keys(body.details).sort(), ["reason", "reference", "since"]);
    }
  });

  test("idempotent replays of earlier writes are redacted too (expense, receipt, group)", async () => {
    const { g, bodies, editBody, keys, ex } = f;
    const replays = [
      ["create equal", await h.create("a", g.id, bodies.equal, keys.equal)],
      ["create itemized", await h.create("a", g.id, bodies.itemized, keys.itemized)],
      ["edit", await h.edit("a", g.id, ex.equal.id, editBody, keys.edit)],
      ["delete", await h.del("a", g.id, ex.doomed.id, 1, keys.delete)],
      ["receipt upload", await upload("a", g.id, ex.itemized.id, img.jpeg(), keys.upload)],
      ["leave (now a former member)", await leaveWith("d", g.id, keys.leave)],
    ];
    for (const [label, res] of replays) {
      ok(res, 200);
      assert.equal(res.headers["idempotent-replayed"], "true", label);
      assertNoFigures(res.body.data, label);
      if (res.body.data.expense) assert.equal(res.body.data.expense.financialsHidden, true, label);
      if (res.body.data.balances) {
        assert.equal(res.body.data.balances.balanceStatus, "locked");
        assert.ok(res.body.data.balances.members.every((x) => x.balanceMinor === null));
      }
    }
  });

  test("stored documents are byte-identical: redaction never writes", async () => {
    const after = await rawState(f.g.id);
    assert.equal(after.entries, before.entries);
    assert.equal(after.revisions, before.revisions);
    assert.equal(after.members, before.members);
    // the only change to expenses is the receipt attached while locked (and the updatedAt it bumps)
    const strip = (json) => JSON.parse(json).map(({ receipts, updatedAt, ...rest }) => rest);
    assert.deepEqual(strip(after.expenses), strip(before.expenses));
  });

  test("after unlock the same requests return the full figures again", async () => {
    await db().collection("split_groups").updateOne({ _id: oid(f.g.id) }, { $set: { "financialLock.state": "unlocked" } });
    for (const viewer of ["b", "d"]) {
      for (const [label, url] of readRoutes(f.g, f.m, f.ex, viewer)) {
        if (label.startsWith("GET /groups")) continue; // cards carry updatedAt
        const data = ok(await h.api().get(url).set(h.as(viewer))).data;
        const unlocked = unlockedBodies.get(`${viewer} ${label}`);
        if (label === "GET expense exact") {
          assert.equal(data.receipts.length, 1); // attached while locked
          continue;
        }
        if (label.includes("balance")) {
          assert.equal(data.balanceStatus, "verified", label);
          assert.deepEqual(data.balances || data.member, unlocked.balances || unlocked.member, label);
          continue;
        }
        if (label === "GET expenses" || label === "GET expenses (deleted too)") {
          assert.deepEqual(data.items.map((x) => x.amountMinor), unlocked.items.map((x) => x.amountMinor), label);
          continue;
        }
        assert.deepEqual(data, unlocked, label);
      }
    }
    await reconcile(f.g.id);
  });
});

describe("unverified (not yet locked) and conflicts", () => {
  test("a write whose follow-up verification fails: 201, but the response hides everything and the group locks", async () => {
    const g = await h.group();
    await h.created("a", g.id, h.expenseBody(g.m));
    // offsetting drift on members the next write does NOT touch: Σ cache stays 0 and the write
    // path's checkpoint-relative check (Step 4.4) only covers touched members, so the write goes
    // through and the follow-up verification of the response finds the drift
    const groups = db().collection("split_groups");
    await groups.updateOne({ _id: oid(g.id), "members._id": oid(g.m.c) }, { $inc: { "members.$.balanceMinor": 7 } });
    await groups.updateOne({ _id: oid(g.id), "members._id": oid(g.m.d) }, { $inc: { "members.$.balanceMinor": -7 } });
    const res = ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "Second", splitInput: { participants: [g.m.a, g.m.b] } })), 201).data;
    assertNoFigures(res, "create response after drift");
    assert.equal(res.expense.financialsHidden, true);
    assert.equal(res.balances.balanceStatus, "unverified");
    assert.equal((await groups.findOne({ _id: oid(g.id) })).financialLock.reason, "cache_drift");
    const list = ok(await h.api().get(`${base}/groups/${g.id}/expenses`).set(h.as("b"))).data;
    assertNoFigures(list, "list after drift");
  });

  test("EXPENSE_CONFLICT: details.current has figures while unlocked, none if the group locks before the error is sent", async () => {
    const g = await h.group();
    const e = (await h.created("a", g.id, h.expenseBody(g.m))).expense;
    ok(await h.edit("a", g.id, e.id, h.editable(e, { description: "First" })));
    const stale = ok(await h.edit("a", g.id, e.id, h.editable(e, { description: "Stale" })), 409, "EXPENSE_CONFLICT");
    assert.equal(stale.details.current.financialsHidden, false);
    assert.equal(stale.details.current.amountMinor, 90000);

    // the conflict is built inside the transaction (group unlocked); a lock lands before it is sent
    const current = stale.details.current;
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1" });
    await assert.rejects(
      expenseService.withLedgerLock(g.id, async () => {
        throw new SplitError(409, "EXPENSE_CONFLICT", "Someone changed this expense while you were editing.", { current });
      }),
      (error) => {
        assert.equal(error.details.current.financialsHidden, true);
        assertNoFigures(error.details, "conflict details");
        assert.equal(error.details.current.description, "First");
        return true;
      }
    );
  });
});

describe("Step 4.2 hardening: late locks, error bodies, drift, races", () => {
  const operatorLock = (groupId) => lockService.lockGroup(groupId, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1" });

  /**
   * The next ledger aggregation first commits a lock on the group, then
   * runs: the lock lands after the request read the (unlocked) group but
   * before it answers.
   */
  const lockDuringNextAggregate = (groupId) => {
    const original = SplitLedgerEntry.aggregate;
    SplitLedgerEntry.aggregate = function (...args) {
      const agg = original.apply(this, args);
      const exec = agg.exec.bind(agg);
      agg.exec = async (...rest) => {
        const session = agg.options && agg.options.session;
        // the write path's own member check runs inside the write transaction (Step 4.4): not the target
        if (session && session.inTransaction()) return exec(...rest);
        SplitLedgerEntry.aggregate = original;
        await operatorLock(groupId);
        return exec(...rest);
      };
      return agg;
    };
    return () => {
      SplitLedgerEntry.aggregate = original;
    };
  };

  for (const [label, url, pick] of [
    ["GET balances", (g) => `${base}/groups/${g.id}/balances`, (d) => d],
    ["GET member balance", (g) => `${base}/groups/${g.id}/balances/${g.m.b}`, (d) => d],
    ["GET /groups/:id", (g) => `${base}/groups/${g.id}`, (d) => d],
    ["GET /groups (card)", () => `${base}/groups`, (d, g) => d.find((card) => card.id === g.id)],
  ]) {
    test(`a lock committed during the read hides every figure: ${label}`, async () => {
      const g = await h.group();
      await h.created("a", g.id, h.expenseBody(g.m));
      const restore = lockDuringNextAggregate(g.id);
      let data;
      try {
        data = pick(ok(await h.api().get(url(g)).set(h.as("b"))).data, g);
      } finally {
        restore();
      }
      assert.equal(data.balanceStatus, "locked", JSON.stringify(data));
      assert.equal(data.financialLock.locked, true);
      assert.match(data.financialLock.reference, /^R-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
      assertNoFigures(data, label);
    });
  }

  test("an expense write whose response is built after a lock lands: 201, nothing shown", async () => {
    const g = await h.group();
    const restore = lockDuringNextAggregate(g.id);
    let res;
    try {
      res = ok(await h.create("a", g.id, h.expenseBody(g.m)), 201).data;
    } finally {
      restore();
    }
    assert.equal(res.expense.financialsHidden, true);
    assert.equal(res.balances.balanceStatus, "locked");
    assertNoFigures(res, "create response");
    await reconcile(g.id); // the write itself committed completely
  });

  test("5xx bodies are generic: no internal message, no details; the group locks (ledger_invariant)", async () => {
    const g = await h.group();
    ledgerService.failNextAppendForTest("invariant");
    const res = await h.create("a", g.id, h.expenseBody(g.m));
    assert.equal(res.status, 500);
    assert.deepEqual(Object.keys(res.body).sort(), ["code", "message", "success"]);
    assert.equal(res.body.message, "Something went wrong. Please try again.");
    assert.doesNotMatch(res.body.message, /Injected|INC-|ledger|invariant/i);
    assert.doesNotMatch(JSON.stringify(res.body), /INC-|R-[0-9A-Z]{4}-/);
    const stored = await db().collection("split_groups").findOne({ _id: oid(g.id) });
    assert.equal(stored.financialLock.reason, "ledger_invariant");
    assert.equal(stored.ledgerSeq, 0); // rolled back
    const view = ok(await h.api().get(`${base}/groups/${g.id}`).set(h.as("b"))).data;
    assert.equal(view.balanceStatus, "locked");
    assert.equal(view.financialLock.reference, stored.financialLock.publicRef);
  });

  for (const [label, run] of [
    ["leave", (g) => h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("c")).set("Idempotency-Key", newKey()).send({})],
    ["remove member", (g) => h.api().delete(`${base}/groups/${g.id}/members/${g.m.c}`).set(h.as("a")).set("Idempotency-Key", newKey())],
    ["delete group", (g) => h.api().delete(`${base}/groups/${g.id}`).set(h.as("a"))],
  ]) {
    test(`cache drift found by a guard (${label}): 423 with the public reference, no amounts, group locked`, async () => {
      const g = await h.group();
      const groups = db().collection("split_groups");
      await groups.updateOne({ _id: oid(g.id), "members._id": oid(g.m.c) }, { $inc: { "members.$.balanceMinor": 7 } });
      await groups.updateOne({ _id: oid(g.id), "members._id": oid(g.m.d) }, { $inc: { "members.$.balanceMinor": -7 } });
      const body = ok(await run(g), 423, "GROUP_LOCKED");
      assertNoFigures(body, label);
      const stored = await groups.findOne({ _id: oid(g.id) });
      assert.equal(stored.financialLock.reason, "cache_drift");
      assert.deepEqual(body.details, {
        reason: body.message,
        reference: stored.financialLock.publicRef,
        since: stored.financialLock.lockedAt.toISOString().slice(0, 10),
      });
      // nothing changed: c is still an active member, the group still exists
      assert.equal(stored.status, "active");
      assert.equal(stored.members.find((x) => String(x._id) === g.m.c).status, "active");
    });
  }

  test("expense writes racing a lock: each is 201 with a consistent view or 423; nothing partial", async () => {
    const g = await h.group();
    await h.created("a", g.id, h.expenseBody(g.m));
    const writes = Array.from({ length: 8 }, (_, i) =>
      h.createRetrying(i % 2 ? "a" : "b", g.id, h.expenseBody(g.m, { description: `Race ${i}`, amountMinor: 3000 + i, payers: [{ memberId: g.m.c, paidMinor: 3000 + i }] }))
    );
    const [, ...results] = await Promise.all([operatorLock(g.id), ...writes]);
    let committed = 0;
    for (const res of results) {
      if (res.status === 423) {
        assert.equal(res.body.code, "GROUP_LOCKED");
        assertNoFigures(res.body, "423 race");
        continue;
      }
      const data = ok(res, 201).data;
      committed += 1;
      if (data.balances.balanceStatus === "verified") {
        assert.equal(data.expense.financialsHidden, false);
        assert.ok(data.balances.members.every((x) => Number.isSafeInteger(x.balanceMinor)));
      } else {
        assert.equal(data.balances.balanceStatus, "locked");
        assert.equal(data.expense.financialsHidden, true);
        assertNoFigures(data, "201 after lock");
      }
    }
    const stored = await db().collection("split_groups").findOne({ _id: oid(g.id) });
    assert.equal(stored.financialLock.state, "locked");
    assert.equal(stored.ledgerSeq, 1 + committed);
    assert.equal(await db().collection("split_expenses").countDocuments({ group: oid(g.id) }), 1 + committed);
    await reconcile(g.id);
  });
});

describe("non-financial writes, invites and direct groups while locked (S6 for every access level)", () => {
  const operatorLock = (groupId) => lockService.lockGroup(groupId, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1" });
  const groupsOf = () => db().collection("split_groups");

  const assertLockedView = (data, label) => {
    assert.equal(data.balanceStatus, "locked", label);
    assert.equal(data.financialLock.locked, true, label);
    assert.match(data.financialLock.reference, /^R-[0-9A-Z]{4}-[0-9A-Z]{4}$/, label);
    assert.match(data.financialLock.since, /^\d{4}-\d{2}-\d{2}$/, label);
    assert.deepEqual(Object.keys(data.financialLock).sort(), ["locked", "message", "reference", "since"], label);
    assertNoFigures(data, label);
  };

  test("rename, members, roles, invites, ownership transfer (and its replay), archive: 2xx without any figure", async () => {
    const g = await h.group("a", ["b", "c"]);
    // c leaves with a zero balance first (former member); a and b keep balances
    ok(await leaveWith("c", g.id, newKey()));
    await h.created("a", g.id, h.expenseBody(g.m, { amountMinor: 5001, payers: [{ memberId: g.m.a, paidMinor: 5001 }], splitInput: { participants: [g.m.a, g.m.b] } }));
    const placeholder = ok(await h.api().post(`${base}/groups/${g.id}/members`).set(h.as("a")).send({ displayName: "Ravi" }), 201).data;
    await operatorLock(g.id);
    const lockBefore = (await groupsOf().findOne({ _id: oid(g.id) })).financialLock;

    const calls = [
      ["rename", () => h.api().patch(`${base}/groups/${g.id}`).set(h.as("a")).send({ name: "Renamed while locked" }), 200],
      ["add member", () => h.api().post(`${base}/groups/${g.id}/members`).set(h.as("b")).send({ displayName: "Mira" }), 201],
      ["update member role", () => h.api().patch(`${base}/groups/${g.id}/members/${g.m.b}`).set(h.as("a")).send({ role: "member" }), 200],
    ];
    for (const [label, call, status] of calls) assertLockedView(ok(await call(), status).data, label);

    // invites: create, public preview, accept into the locked group (no loadGroupAccess on that route)
    const invite = ok(await h.api().post(`${base}/groups/${g.id}/members/${placeholder.addedMemberId}/invite`).set(h.as("a")), 201).data;
    assertNoFigures(invite, "create invite");
    const preview = ok(await h.api().get(`${base}/invites/${invite.token}`)).data;
    assert.deepEqual(Object.keys(preview).sort(), ["expiresAt", "groupColor", "groupIcon", "groupName", "inviterName", "placeholderName"]);
    assertNoFigures(preview, "invite preview");
    assertLockedView(ok(await h.api().post(`${base}/invites/${invite.token}/accept`).set(h.as("z"))).data, "accept invite");
    assertNoFigures(ok(await h.api().post(`${base}/groups/${g.id}/members/${placeholder.addedMemberId}/invite`).set(h.as("a")), 422), "invite for a linked member");

    // ownership transfer is not financial: allowed while locked; its replay is redacted too
    const key = newKey();
    const transfer = () => h.api().post(`${base}/groups/${g.id}/transfer-ownership`).set(h.as("a")).set("Idempotency-Key", key).send({ toMemberId: g.m.b });
    assertLockedView(ok(await transfer()).data, "transfer ownership");
    const replay = await transfer();
    assert.equal(replay.headers["idempotent-replayed"], "true");
    assertLockedView(ok(replay).data, "transfer ownership replay");

    assertLockedView(ok(await h.api().post(`${base}/groups/${g.id}/archive`).set(h.as("b"))).data, "archive");
    assertLockedView(ok(await h.api().post(`${base}/groups/${g.id}/unarchive`).set(h.as("b"))).data, "unarchive");

    // former member: reads are redacted, writes are 403 without figures; outsiders 404
    assertLockedView(ok(await h.api().get(`${base}/groups/${g.id}`).set(h.as("c"))).data, "former member GET group");
    const formerList = ok(await h.api().get(`${base}/groups?include=former`).set(h.as("c"))).data.find((x) => x.id === g.id);
    assert.equal(formerList.myBalanceMinor, null);
    assertLockedView(formerList, "former member groups card");
    for (const res of [
      await h.api().patch(`${base}/groups/${g.id}`).set(h.as("c")).send({ name: "x" }),
      await h.api().post(`${base}/groups/${g.id}/members`).set(h.as("c")).send({ displayName: "x" }),
    ]) {
      assertNoFigures(ok(res, 403, "READ_ONLY_FORMER_MEMBER"), "former member write");
    }
    for (const res of [
      await h.api().get(`${base}/groups/${g.id}`).set(h.as("e")),
      await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("e")),
      await h.api().patch(`${base}/groups/${g.id}`).set(h.as("e")).send({ name: "x" }),
    ]) {
      assertNoFigures(ok(res, 404, "NOT_FOUND"), "outsider");
    }

    // none of this changed the lock: same reason, time, origin, incident and reference (P7)
    const lockAfter = (await groupsOf().findOne({ _id: oid(g.id) })).financialLock;
    for (const field of ["state", "reason", "lockedAt", "lockedBy", "lockedByOperatorId", "incidentId", "publicRef"]) {
      assert.deepEqual(lockAfter[field], lockBefore[field], field);
    }
  });

  test("POST /direct for an existing locked two-person group: 200 without figures", async () => {
    const view = ok(await h.api().post(`${base}/direct`).set(h.as("a")).send({ userId: h.users.z.id }), 201).data;
    const me = view.members.find((x) => x.userId === h.users.a.id).id;
    const other = view.members.find((x) => x.userId === h.users.z.id).id;
    await h.created("a", view.id, { description: "Taxi", category: "travel", expenseDate: "2026-12-01", amountMinor: 777, currency: "INR", payers: [{ memberId: me, paidMinor: 777 }], splitMethod: "equal", splitInput: { participants: [me, other] } });
    const unlocked = ok(await h.api().post(`${base}/direct`).set(h.as("z")).send({ userId: h.users.a.id })).data;
    assert.equal(unlocked.balanceStatus, "verified");
    assert.ok(figuresIn(unlocked).length > 0, "figures are visible while unlocked");
    await operatorLock(view.id);
    for (const who of ["a", "z"]) {
      const target = who === "a" ? h.users.z.id : h.users.a.id;
      assertLockedView(ok(await h.api().post(`${base}/direct`).set(h.as(who)).send({ userId: target })).data, `direct ${who}`);
    }
  });
});

describe("redaction helpers (pure)", () => {
  test("redactSplitInput keeps member lists and labels only; unknown fields are dropped", () => {
    const input = {
      participants: ["A", "B"],
      exact: [{ memberId: "A", amountMinor: 5, extra: 1 }],
      percent: [{ memberId: "A", bps: 10000 }],
      shares: [{ memberId: "A", shareUnits: 100 }],
      items: [{ label: "X", amountMinor: 9, consumers: [{ memberId: "A", shareUnits: 2 }], secret: 1 }],
      adjustments: { taxMinor: 1, serviceMinor: 2, tipMinor: 3, discountMinor: 4 },
      surprise: { amountMinor: 1 },
    };
    assert.deepEqual(redaction.redactSplitInput(input), {
      participants: ["A", "B"],
      exact: [{ memberId: "A", amountMinor: null }],
      percent: [{ memberId: "A", bps: null }],
      shares: [{ memberId: "A", shareUnits: null }],
      items: [{ label: "X", amountMinor: null, consumers: [{ memberId: "A", shareUnits: null }] }],
      adjustments: { taxMinor: null, serviceMinor: null, tipMinor: null, discountMinor: null },
    });
    assert.deepEqual(redaction.redactSplitInput(null), {});
  });

  test("redactExpenseView is an allow-list: a field added to the view later never leaks", () => {
    const view = { id: "1", description: "D", amountMinor: 5, payers: [], shares: [], receipts: [{ id: "r" }], details: { members: [] }, newSecretTotalMinor: 5, splitInput: {} };
    const out = redaction.redactExpenseView(view);
    assert.equal("newSecretTotalMinor" in out, false);
    assert.deepEqual([out.amountMinor, out.details, out.receipts, out.receiptCount], [null, null, [], 1]);
  });

  test("scrubAmounts nulls amount-like numbers at any depth, empties receipts, drops details", () => {
    const out = redaction.scrubAmounts({ a: { b: [{ xMinor: 5, bps: 1, shareUnits: 2, n: 3 }] }, receipts: [{ size: 1 }], details: { y: 1 }, version: 4, label: "₹5" });
    assert.deepEqual(out, { a: { b: [{ xMinor: null, bps: null, shareUnits: null, n: 3 }] }, receipts: [], details: null, version: 4, label: "₹5" });
  });
});
