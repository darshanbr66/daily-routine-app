/**
 * Split & Settle Phase 3 — expenses, ledger, preview.
 *
 * Integration tests against the real app on a single-node replica set.
 * After every scenario the test-only reconciliation helper (C4) proves
 * the ledger, the cached balances, the expenses and expenseCount agree.
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile } = require("./helpers/reconcile");
const { createRandom } = require("./helpers/random");

const h = createHarness();
const { base } = h;
let lockService, activityService, ledgerService;

before(async () => {
  await h.start();
  lockService = require("../../src/services/split/lock.service.js");
  activityService = require("../../src/services/split/activity.service.js");
  ledgerService = require("../../src/services/split/ledger.service.js");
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

/* ------------------------------------------------------------------ */

describe("feature flag and access", () => {
  test("flag off → expense, preview and receipt routes are 404", async () => {
    const g = await h.group();
    process.env.SPLIT_SETTLE_ENABLED = "false";
    try {
      ok(await h.create("a", g.id, h.expenseBody(g.m)), 404);
      ok(await h.api().post(`${base}/preview`).set(h.as("a")).send({}), 404);
      ok(await h.api().get(`${base}/groups/${g.id}/expenses`).set(h.as("a")), 404);
    } finally {
      process.env.SPLIT_SETTLE_ENABLED = "true";
    }
  });

  test("no token → 401; outsider → 404; missing Idempotency-Key → 400", async () => {
    const g = await h.group();
    ok(await h.api().get(`${base}/groups/${g.id}/expenses`), 401);
    ok(await h.create("e", g.id, h.expenseBody(g.m)), 404, "NOT_FOUND");
    const res = await h.api().post(`${base}/groups/${g.id}/expenses`).set(h.as("a")).send(h.expenseBody(g.m));
    ok(res, 400);
    assert.equal((await h.counts(g.id)).expenses, 0);
  });
});

describe("create — all methods, ledger, revisions, activity", () => {
  test("equal split: shares, balances, ledger entry, revision, activity, expenseCount", async () => {
    const g = await h.group();
    const res = await h.create("a", g.id, h.expenseBody(g.m, { amountMinor: 100, payers: [{ memberId: g.m.a, paidMinor: 100 }] }));
    const data = ok(res, 201).data;
    const { expense, balances } = data;
    assert.equal(expense.version, 1);
    assert.equal(expense.status, "active");
    // 100 / 3 → 34, 33, 33 (largest remainder, member order — financial rules §4)
    assert.deepEqual(
      expense.shares.map((s) => s.shareMinor).sort((x, y) => y - x),
      [34, 33, 33]
    );
    const bal = Object.fromEntries(balances.members.map((x) => [x.memberId, x.balanceMinor]));
    assert.equal(bal[g.m.a] + bal[g.m.b] + bal[g.m.c] + bal[g.m.d], 0);
    assert.equal(bal[g.m.d], 0);
    assert.equal(balances.source, "ledger");
    assert.equal(expense.permissions.canEdit, true);

    const counts = await h.counts(g.id);
    assert.equal(counts.entries, 1);
    assert.equal(counts.revisions, 1);
    assert.equal(counts.expenseCount, 1);
    const entry = await h.SplitLedgerEntry.findOne({ group: g.id }).lean();
    assert.equal(entry.kind, "expense");
    assert.equal(entry.sequence, 1);
    assert.ok(entry.edges.length >= 1);
    const act = await h.SplitActivity.findOne({ group: g.id, action: "expense_created" }).lean();
    assert.ok(act, "activity recorded");
    assert.equal(JSON.stringify(act).includes("Asha"), false, "activity holds ids, not names");

    const view = ok(await h.api().get(`${base}/groups/${g.id}`).set(h.as("a"))).data;
    assert.equal(view.totals.expenseCount, 1);
    await reconcile(g.id);
  });

  test("exact, percentage, shares and itemized", async () => {
    const g = await h.group();
    const pay = (amount) => [{ memberId: g.m.b, paidMinor: amount }];
    const exact = ok(
      await h.create(
        "a",
        g.id,
        h.expenseBody(g.m, {
          description: "Exact",
          amountMinor: 1000,
          payers: pay(1000),
          splitMethod: "exact",
          splitInput: { exact: [{ memberId: g.m.a, amountMinor: 700 }, { memberId: g.m.c, amountMinor: 300 }] },
        })
      ),
      201
    ).data.expense;
    assert.deepEqual(exact.shares.map((s) => s.shareMinor), [700, 300]);

    const pct = ok(
      await h.create(
        "a",
        g.id,
        h.expenseBody(g.m, {
          description: "Percent",
          amountMinor: 1001,
          payers: pay(1001),
          splitMethod: "percentage",
          splitInput: { percent: [{ memberId: g.m.a, bps: 5000 }, { memberId: g.m.c, bps: 5000 }] },
        })
      ),
      201
    ).data.expense;
    assert.equal(pct.shares.reduce((sum, s) => sum + s.shareMinor, 0), 1001);

    const shares = ok(
      await h.create(
        "a",
        g.id,
        h.expenseBody(g.m, {
          description: "Shares",
          amountMinor: 900,
          payers: pay(900),
          splitMethod: "shares",
          splitInput: { shares: [{ memberId: g.m.a, shareUnits: 200 }, { memberId: g.m.c, shareUnits: 100 }] },
        })
      ),
      201
    ).data.expense;
    assert.deepEqual(shares.shares.map((s) => s.shareMinor), [600, 300]);

    const itemized = ok(
      await h.create(
        "a",
        g.id,
        h.expenseBody(g.m, {
          description: "Itemized",
          amountMinor: 1100,
          payers: pay(1100),
          splitMethod: "itemized",
          splitInput: {
            items: [
              { label: "Pizza", amountMinor: 600, consumers: [{ memberId: g.m.a }, { memberId: g.m.c }] },
              { label: "Juice", amountMinor: 400, consumers: [{ memberId: g.m.d }] },
            ],
            adjustments: { taxMinor: 100 },
          },
        })
      ),
      201
    ).data.expense;
    assert.equal(itemized.shares.reduce((sum, s) => sum + s.shareMinor, 0), 1100);
    assert.ok(itemized.details, "itemized details kept");

    assert.equal((await h.counts(g.id)).expenseCount, 4);
    await reconcile(g.id);
  });

  test("only the payer participates → entry with no postings, balances unchanged", async () => {
    const g = await h.group();
    const res = await h.create(
      "a",
      g.id,
      h.expenseBody(g.m, { splitInput: { participants: [g.m.a] } })
    );
    ok(res, 201);
    const entry = await h.SplitLedgerEntry.findOne({ group: g.id }).lean();
    assert.equal(entry.postings.length, 0);
    assert.deepEqual(Object.values(await h.balances(g.id)), [0, 0, 0, 0]);
    await reconcile(g.id);
  });

  test("payers paying in parts; former payer amounts must sum to the total", async () => {
    const g = await h.group();
    const body = h.expenseBody(g.m, {
      payers: [
        { memberId: g.m.a, paidMinor: 50000 },
        { memberId: g.m.b, paidMinor: 40000 },
      ],
    });
    ok(await h.create("a", g.id, body), 201);
    const bad = h.expenseBody(g.m, { description: "Bad", payers: [{ memberId: g.m.a, paidMinor: 1 }] });
    const res = await h.create("a", g.id, bad);
    assert.equal(res.status, 422);
    assert.equal((await h.counts(g.id)).expenses, 1);
    await reconcile(g.id);
  });
});

describe("payersEqually on save (server computes the payer split)", () => {
  test("create and edit with payersEqually store explicit engine amounts; both forms together → 400", async () => {
    const g = await h.group();
    const { payers, ...rest } = h.expenseBody(g.m, { amountMinor: 1000 });
    assert.ok(payers);
    const e = ok(await h.create("a", g.id, { ...rest, payersEqually: [g.m.c, g.m.a, g.m.b] }), 201).data.expense;
    // largest remainder with member-id tie-break; Σ = 1000
    assert.equal(e.payers.reduce((acc, p) => acc + p.paidMinor, 0), 1000);
    assert.deepEqual(new Set(e.payers.map((p) => p.memberId)), new Set([g.m.a, g.m.b, g.m.c]));
    const preview = ok(
      await h.api().post(`${base}/preview`).set(h.as("a")).send({ groupId: g.id, amountMinor: 1000, currency: "INR", payersEqually: [g.m.c, g.m.a, g.m.b], splitMethod: "equal", splitInput: rest.splitInput })
    ).data;
    assert.deepEqual(e.payers, preview.payers, "save and preview use the same engine function");

    const { payers: _p, ...editable } = h.editable(e);
    assert.ok(_p);
    const edited = ok(await h.edit("a", g.id, e.id, { ...editable, amountMinor: 4, payersEqually: [g.m.a, g.m.b] })).data.expense;
    assert.deepEqual(edited.payers.map((p) => p.paidMinor), [2, 2]);
    ok(await h.edit("a", g.id, e.id, { ...h.editable(edited), payersEqually: [g.m.a] }), 400, "VALIDATION_ERROR");
    ok(await h.create("a", g.id, { ...rest, amountMinor: 1, payersEqually: [g.m.a, g.m.b] }), 422, "AMOUNT_TOO_SMALL_FOR_PAYERS");
    await reconcile(g.id);
  });
});

describe("validation — nothing is stored on refusal", () => {
  test("bad fields → 4xx with codes", async () => {
    const g = await h.group();
    const cases = [
      [{ description: "" }, 400],
      [{ description: "x".repeat(121) }, 400],
      [{ category: "spaceships" }, 422, "INVALID_CATEGORY"],
      [{ expenseDate: "2099-01-01" }, 422, "INVALID_DATE"],
      [{ expenseDate: "2024-02-30" }, 422, "INVALID_DATE"],
      [{ expenseDate: "1999-12-31" }, 422, "INVALID_DATE"],
      [{ amountMinor: 1.5 }, 422],
      [{ amountMinor: -5 }, 422],
      [{ splitInput: { participants: [new mongoose.Types.ObjectId().toString()] } }, 422, "MEMBER_NOT_IN_GROUP"],
      [{ payers: [{ memberId: "not-a-member", paidMinor: 90000 }] }, 422, "MEMBER_NOT_IN_GROUP"],
      [{ surprise: true }, 400],
      [{ clientShares: [{ memberId: "x", shareMinor: 1 }] }, 422, "SPLIT_RECALCULATION_MISMATCH"],
    ];
    for (const [overrides, status, code] of cases) {
      const res = await h.create("a", g.id, h.expenseBody(g.m, overrides));
      assert.equal(res.status, status, `${JSON.stringify(overrides)} → ${JSON.stringify(res.body)}`);
      if (code) assert.equal(res.body.code, code);
    }
    const counts = await h.counts(g.id);
    assert.equal(counts.expenses, 0);
    assert.equal(counts.entries, 0);
    assert.equal(counts.ledgerSeq, 0, "refusals don't reserve sequence numbers");
  });

  test("matching clientShares are accepted and never required", async () => {
    const g = await h.group();
    const clientShares = [g.m.a, g.m.b, g.m.c].map((memberId) => ({ memberId, shareMinor: 30000 }));
    ok(await h.create("a", g.id, h.expenseBody(g.m, { clientShares })), 201);
  });

  test("currency must be the group's", async () => {
    const g = await h.group();
    const res = await h.create("a", g.id, h.expenseBody(g.m, { currency: "USD" }));
    assert.equal(res.status, 422);
    assert.equal((await h.counts(g.id)).expenses, 0);
  });
});

describe("idempotency and probable duplicates (CC-5, CC-11)", () => {
  test("same key + same body → one expense, replay; same key + other body → 422", async () => {
    const g = await h.group();
    const key = newKey();
    const body = h.expenseBody(g.m);
    const first = ok(await h.create("a", g.id, body, key), 201).data;
    const replay = await h.create("a", g.id, body, key);
    ok(replay, 200);
    assert.equal(replay.headers["idempotent-replayed"], "true");
    assert.equal(replay.body.data.expense.id, first.expense.id);
    ok(await h.create("a", g.id, { ...body, amountMinor: 1, payers: [{ memberId: g.m.a, paidMinor: 1 }] }, key), 422, "IDEMPOTENCY_KEY_REUSED");
    assert.equal((await h.counts(g.id)).expenses, 1);
  });

  test("POSSIBLE_DUPLICATE does not consume the key; confirm with the same key → one expense", async () => {
    const g = await h.group();
    const body = h.expenseBody(g.m, { description: "Taxi  home" });
    ok(await h.create("a", g.id, body), 201);

    const key = newKey();
    const before = await h.counts(g.id);
    const dup = ok(await h.create("b", g.id, { ...body, description: "  TAXI home " }, key), 409, "POSSIBLE_DUPLICATE");
    assert.ok(dup.details.duplicateOf.id);
    const afterRefusal = await h.counts(g.id);
    assert.equal(afterRefusal.keys, before.keys, "the refusal did not store the key");
    assert.equal(afterRefusal.ledgerSeq, before.ledgerSeq);

    const confirmed = await h.create("b", g.id, { ...body, description: "  TAXI home ", confirmDuplicate: true }, key);
    ok(confirmed, 201);
    // a retry of the confirmed request (with or without the flag) replays, never 422, never a third expense
    ok(await h.create("b", g.id, { ...body, description: "  TAXI home ", confirmDuplicate: true }, key), 200);
    ok(await h.create("b", g.id, { ...body, description: "  TAXI home " }, key), 200);
    assert.equal((await h.counts(g.id)).expenses, 2);
    await reconcile(g.id);
  });

  test("not a duplicate: substring description, other payer, other amount, other date", async () => {
    const g = await h.group();
    const body = h.expenseBody(g.m, { description: "Lunch" });
    ok(await h.create("a", g.id, body), 201);
    ok(await h.create("a", g.id, { ...body, description: "Lunch at the beach" }), 201);
    ok(await h.create("a", g.id, { ...body, payers: [{ memberId: g.m.b, paidMinor: 90000 }] }), 201);
    ok(await h.create("a", g.id, { ...body, amountMinor: 90001, payers: [{ memberId: g.m.a, paidMinor: 90001 }] }), 201);
    ok(await h.create("a", g.id, { ...body, expenseDate: "2025-01-01" }), 201);
  });

  test("a deleted expense is not a duplicate candidate", async () => {
    const g = await h.group();
    const body = h.expenseBody(g.m, { description: "Snacks" });
    const first = ok(await h.create("a", g.id, body), 201).data.expense;
    ok(await h.del("a", g.id, first.id, 1));
    ok(await h.create("a", g.id, body), 201);
  });

  test("concurrent requests with the same key → exactly one expense", async () => {
    const g = await h.group();
    const key = newKey();
    const body = h.expenseBody(g.m);
    const results = await Promise.all(Array.from({ length: 6 }, () => h.create("a", g.id, body, key)));
    for (const res of results) assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal((await h.counts(g.id)).expenses, 1);
    await reconcile(g.id);
  });
});

describe("edit, delete, restore (D3, D6)", () => {
  test("descriptive-only edit → reversal + new entry, same balances, new revision", async () => {
    const g = await h.group();
    const created = ok(await h.create("a", g.id, h.expenseBody(g.m)), 201).data.expense;
    const balancesBefore = await h.balances(g.id);
    const res = await h.edit("a", g.id, created.id, h.editable(created, { description: "Dinner (paneer)", notes: "Table 4", reason: "typo" }));
    const updated = ok(res).data.expense;
    assert.equal(updated.version, 2);
    assert.equal(updated.description, "Dinner (paneer)");
    assert.deepEqual(await h.balances(g.id), balancesBefore);

    const entries = await h.SplitLedgerEntry.find({ group: g.id }).sort({ sequence: 1 }).lean();
    assert.deepEqual(entries.map((e) => e.kind), ["expense", "expense_reversal", "expense"]);
    assert.equal(String(entries[1].reverses), String(entries[0]._id));
    assert.equal(entries[2].source.version, 2);

    const revisions = ok(await h.api().get(`${base}/groups/${g.id}/expenses/${created.id}/revisions`).set(h.as("c"))).data;
    assert.deepEqual(revisions.map((r) => r.action), ["created", "updated"]);
    assert.equal(revisions[1].reason, "typo");
    assert.equal(revisions[1].actorRole, "owner");
    await reconcile(g.id);
  });

  test("amount edit moves balances; stale version → 409 EXPENSE_CONFLICT with current", async () => {
    const g = await h.group();
    const created = ok(await h.create("a", g.id, h.expenseBody(g.m)), 201).data.expense;
    const next = h.editable(created, {
      amountMinor: 120000,
      payers: [{ memberId: g.m.a, paidMinor: 120000 }],
      splitInput: { participants: [g.m.a, g.m.b, g.m.c, g.m.d] },
    });
    ok(await h.edit("a", g.id, created.id, next));
    const balances = await h.balances(g.id);
    assert.equal(balances[g.m.a], 90000);
    assert.equal(balances[g.m.d], -30000);

    const conflict = ok(await h.edit("a", g.id, created.id, { ...next, description: "Old copy" }), 409, "EXPENSE_CONFLICT");
    assert.equal(conflict.details.current.version, 2);
    await reconcile(g.id);
  });

  test("delete reverses; restore re-posts; wrong states are refused", async () => {
    const g = await h.group();
    const created = ok(await h.create("a", g.id, h.expenseBody(g.m)), 201).data.expense;
    ok(await h.restore("a", g.id, created.id, 1), 409, "EXPENSE_NOT_DELETED");
    ok(await h.del("a", g.id, created.id, 5), 409, "EXPENSE_CONFLICT");
    ok(await h.del("a", g.id, created.id, "x"), 400);

    const deleted = ok(await h.del("a", g.id, created.id, 1)).data.expense;
    assert.equal(deleted.status, "deleted");
    assert.deepEqual(Object.values(await h.balances(g.id)), [0, 0, 0, 0]);
    assert.equal((await h.counts(g.id)).expenseCount, 0);
    ok(await h.del("a", g.id, created.id, 2), 409, "EXPENSE_DELETED");
    ok(await h.edit("a", g.id, created.id, h.editable(deleted)), 409, "EXPENSE_DELETED");

    const list = ok(await h.api().get(`${base}/groups/${g.id}/expenses`).set(h.as("a"))).data;
    assert.equal(list.items.length, 0);
    const withDeleted = ok(await h.api().get(`${base}/groups/${g.id}/expenses?includeDeleted=true`).set(h.as("a"))).data;
    assert.equal(withDeleted.items.length, 1);

    const restored = ok(await h.restore("a", g.id, created.id, 2)).data.expense;
    assert.equal(restored.status, "active");
    assert.equal(restored.version, 3);
    assert.equal((await h.balances(g.id))[g.m.a], 60000);
    assert.equal((await h.counts(g.id)).expenseCount, 1);

    const revisions = ok(await h.api().get(`${base}/groups/${g.id}/expenses/${created.id}/revisions`).set(h.as("a"))).data;
    assert.deepEqual(revisions.map((r) => r.action), ["created", "deleted", "restored"]);
    await reconcile(g.id);
  });

  test("delete is safely repeatable with the same key", async () => {
    const g = await h.group();
    const created = ok(await h.create("a", g.id, h.expenseBody(g.m)), 201).data.expense;
    const key = newKey();
    ok(await h.del("a", g.id, created.id, 1, key));
    const again = await h.del("a", g.id, created.id, 1, key);
    ok(again, 200);
    assert.equal(again.headers["idempotent-replayed"], "true");
    assert.equal((await h.counts(g.id)).entries, 2);
    await reconcile(g.id);
  });
});

describe("permissions — equal member rights over expense records (FR-3.5a, revised)", () => {
  const activityFor = (groupId, expenseId) =>
    mongoose.connection
      .collection("split_activities")
      .find({ group: new mongoose.Types.ObjectId(groupId), "target.id": new mongoose.Types.ObjectId(expenseId) })
      .sort({ createdAt: 1, _id: 1 })
      .toArray();

  test("member A edits and deletes member B's expense; the creator can still change it; both see who did what", async () => {
    // a owner, b admin, c and d plain members: c creates, d (not creator, not admin) changes it
    const g = await h.group();
    const byC = ok(
      await h.create("c", g.id, h.expenseBody(g.m, { description: "C's dinner", payers: [{ memberId: g.m.c, paidMinor: 90000 }] })),
      201
    ).data.expense;
    assert.equal(byC.createdByMember, g.m.c);

    // every active member — plain member, admin and owner alike — is offered edit
    for (const who of ["a", "b", "c", "d"]) {
      const view = ok(await h.api().get(`${base}/groups/${g.id}/expenses/${byC.id}`).set(h.as(who))).data;
      assert.equal(view.permissions.canEdit, true, `${who} canEdit`);
      assert.equal(view.permissions.canRemoveReceipts, true, `${who} canRemoveReceipts`);
    }

    // d edits c's expense (amount 900 → 600)
    const editedByD = ok(await h.edit("d", g.id, byC.id, h.editable(byC, { description: "Dinner (fixed)", amountMinor: 60000, payers: [{ memberId: g.m.c, paidMinor: 60000 }] }))).data.expense;
    assert.equal(editedByD.version, 2);
    assert.equal(editedByD.createdByMember, g.m.c, "attribution stays with the creator");
    let bal = await h.balances(g.id);
    assert.equal(bal[g.m.c], 40000);
    assert.equal(bal[g.m.a], -20000);
    await reconcile(g.id);

    // the creator can still edit it after someone else did
    const editedByC = ok(await h.edit("c", g.id, byC.id, h.editable(editedByD, { notes: "split three ways" }))).data.expense;
    assert.equal(editedByC.version, 3);

    // d deletes c's expense; balances return to zero
    const deletedByD = ok(await h.del("d", g.id, byC.id, 3)).data.expense;
    assert.equal(deletedByD.status, "deleted");
    bal = await h.balances(g.id);
    for (const key of ["a", "b", "c", "d"]) assert.equal(bal[g.m[key]] || 0, 0, `${key} balance`);
    await reconcile(g.id);

    // c (creator) restores, then deletes it themselves
    const restoredByC = ok(await h.restore("c", g.id, byC.id, 4)).data.expense;
    assert.equal(restoredByC.status, "active");
    assert.equal((await h.balances(g.id))[g.m.c], 40000);
    ok(await h.del("c", g.id, byC.id, 5));
    await reconcile(g.id);

    // a member can also restore and edit an expense created by the owner
    const byA = ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "A's taxi" })), 201).data.expense;
    ok(await h.edit("c", g.id, byA.id, h.editable(byA, { description: "Taxi" })));
    ok(await h.del("d", g.id, byA.id, 2));
    ok(await h.restore("c", g.id, byA.id, 3));
    await reconcile(g.id);

    // the revision history is visible to both members and names the actual actor of each step
    const expected = [
      ["created", g.m.c],
      ["updated", g.m.d],
      ["updated", g.m.c],
      ["deleted", g.m.d],
      ["restored", g.m.c],
      ["deleted", g.m.c],
    ];
    for (const viewer of ["c", "d"]) {
      const revisions = ok(await h.api().get(`${base}/groups/${g.id}/expenses/${byC.id}/revisions`).set(h.as(viewer))).data;
      assert.deepEqual(
        revisions.map((r) => [r.action, r.actorMember]),
        expected,
        `${viewer} sees the full history`
      );
      assert.deepEqual(revisions.map((r) => r.version), [1, 2, 3, 4, 5, 6]);
      for (const r of revisions) assert.ok(!Number.isNaN(Date.parse(r.createdAt)), "timestamp");
      // before/after: consecutive snapshots carry the amounts
      assert.equal(revisions[0].snapshot.amountMinor, 90000);
      assert.equal(revisions[1].snapshot.amountMinor, 60000);
      assert.equal(revisions[3].snapshot.status, "deleted");
    }

    // the activity log records the actor (member and user), action, time and revision reference
    const acts = await activityFor(g.id, byC.id);
    assert.deepEqual(
      acts.map((x) => [x.action, String(x.actorMember), String(x.actorUser), x.target.version]),
      [
        ["expense_created", g.m.c, h.users.c.id, 1],
        ["expense_updated", g.m.d, h.users.d.id, 2],
        ["expense_updated", g.m.c, h.users.c.id, 3],
        ["expense_deleted", g.m.d, h.users.d.id, 4],
        ["expense_restored", g.m.c, h.users.c.id, 5],
        ["expense_deleted", g.m.c, h.users.c.id, 6],
      ]
    );
    assert.equal(acts[1].summary.fromAmountMinor, 90000, "before");
    assert.equal(acts[1].summary.amountMinor, 60000, "after");
    for (const x of acts) assert.ok(x.createdAt instanceof Date);
  });

  test("the audit history cannot be edited or deleted through the API or the models", async () => {
    const g = await h.group();
    const e = ok(await h.create("c", g.id, h.expenseBody(g.m)), 201).data.expense;
    ok(await h.edit("d", g.id, e.id, h.editable(e, { description: "Changed" })));
    const revs = `${base}/groups/${g.id}/expenses/${e.id}/revisions`;
    for (const who of ["a", "c", "d"]) {
      ok(await h.api().put(revs).set(h.as(who)).set("Idempotency-Key", newKey()).send([]), 404);
      ok(await h.api().delete(revs).set(h.as(who)).set("Idempotency-Key", newKey()), 404);
      ok(await h.api().delete(`${revs}/1`).set(h.as(who)).set("Idempotency-Key", newKey()), 404);
      ok(await h.api().delete(`${base}/groups/${g.id}/activity`).set(h.as(who)), 404);
    }
    const SplitActivity = require("../../src/models/split/SplitActivity.js");
    const SplitExpenseRevision = require("../../src/models/split/SplitExpenseRevision.js");
    // (the only permitted bulk delete is the purge of a whole deleted group, filter exactly { group })
    const target = { "target.id": new mongoose.Types.ObjectId(e.id) };
    const ofExpense = { expense: new mongoose.Types.ObjectId(e.id) };
    await assert.rejects(() => SplitActivity.updateMany(target, { $set: { actorMember: null } }));
    await assert.rejects(() => SplitActivity.deleteMany(target));
    await assert.rejects(() => SplitActivity.deleteOne(target));
    await assert.rejects(() => SplitExpenseRevision.updateOne(ofExpense, { $set: { actorMember: null } }));
    await assert.rejects(() => SplitExpenseRevision.deleteMany(ofExpense));
    await assert.rejects(() => SplitExpenseRevision.findOneAndDelete(ofExpense));
    assert.equal(await SplitActivity.countDocuments(target), 2);
    const revisions = ok(await h.api().get(revs).set(h.as("c"))).data;
    assert.deepEqual(revisions.map((r) => r.actorMember), [g.m.c, g.m.d]);
  });

  test("non-members and former members cannot write; locked groups refuse every member", async () => {
    const g = await h.group();
    const byC = ok(await h.create("c", g.id, h.expenseBody(g.m, { description: "C's" })), 201).data.expense;
    // e is not a member: 404, no existence oracle
    ok(await h.edit("e", g.id, byC.id, h.editable(byC, { description: "x" })), 404);
    ok(await h.del("e", g.id, byC.id, 1), 404);
    ok(await h.restore("e", g.id, byC.id, 1), 404);
    ok(await h.api().get(`${base}/groups/${g.id}/expenses/${byC.id}/revisions`).set(h.as("e")), 404);

    // d is not involved (balance 0) and leaves: every write is refused
    ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("d")).set("Idempotency-Key", newKey()).send({}));
    ok(await h.create("d", g.id, h.expenseBody(g.m)), 403, "READ_ONLY_FORMER_MEMBER");
    ok(await h.edit("d", g.id, byC.id, h.editable(byC, { description: "x" })), 403, "READ_ONLY_FORMER_MEMBER");
    ok(await h.del("d", g.id, byC.id, 1), 403, "READ_ONLY_FORMER_MEMBER");
    ok(await h.restore("d", g.id, byC.id, 1), 403, "READ_ONLY_FORMER_MEMBER");

    // locked: neither another member nor the creator nor the owner may change it
    const deleted = ok(await h.create("c", g.id, h.expenseBody(g.m, { description: "To restore" })), 201).data.expense;
    ok(await h.del("b", g.id, deleted.id, 1));
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    const before = await h.counts(g.id);
    for (const who of ["a", "b", "c"]) {
      ok(await h.create(who, g.id, h.expenseBody(g.m, { description: "New" })), 423, "GROUP_LOCKED");
      ok(await h.edit(who, g.id, byC.id, h.editable(byC, { description: "x" })), 423, "GROUP_LOCKED");
      ok(await h.del(who, g.id, byC.id, 1), 423, "GROUP_LOCKED");
      ok(await h.restore(who, g.id, deleted.id, 2), 423, "GROUP_LOCKED");
    }
    assert.deepEqual(await h.counts(g.id), before, "nothing stored while locked");
  });

  test("expense ids are scoped to their group", async () => {
    const g1 = await h.group();
    const g2 = await h.group();
    const e1 = ok(await h.create("a", g1.id, h.expenseBody(g1.m)), 201).data.expense;
    ok(await h.api().get(`${base}/groups/${g2.id}/expenses/${e1.id}`).set(h.as("a")), 404);
    ok(await h.edit("a", g2.id, e1.id, h.editable(e1)), 404);
    ok(await h.del("a", g2.id, e1.id, 1), 404);
    ok(await h.api().get(`${base}/groups/${g1.id}/expenses/not-an-id`).set(h.as("a")), 404);
  });
});

describe("real ledger vs. leave/remove/delete guards; former members", () => {
  test("member with a ledger balance can't leave or be removed; group can't be deleted", async () => {
    const g = await h.group();
    const e = ok(await h.create("a", g.id, h.expenseBody(g.m, { splitInput: { participants: [g.m.a, g.m.d] } })), 201).data.expense;
    ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("d")).set("Idempotency-Key", newKey()).send({}), 409, "MEMBER_HAS_BALANCE");
    ok(await h.api().delete(`${base}/groups/${g.id}/members/${g.m.d}`).set(h.as("a")).set("Idempotency-Key", newKey()), 409, "MEMBER_HAS_BALANCE");
    ok(await h.api().delete(`${base}/groups/${g.id}`).set(h.as("a")), 409, "MEMBER_HAS_BALANCE");

    // deleting the expense brings every balance back to exactly zero
    ok(await h.del("a", g.id, e.id, 1));
    ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("d")).set("Idempotency-Key", newKey()).send({}));
    await reconcile(g.id);
  });

  test("guards read the real ledger: cache drift on a zero-ledger member → 423 and the group locks", async () => {
    const g = await h.group();
    // d takes part in an expense that is then deleted: ledger Σ for d is exactly 0 (entry + reversal)
    const e = ok(await h.create("a", g.id, h.expenseBody(g.m, { splitInput: { participants: [g.m.a, g.m.d] } })), 201).data.expense;
    ok(await h.del("a", g.id, e.id, 1));
    assert.equal((await h.counts(g.id)).entries, 2);
    // corrupt only the cache (raw driver write, as a bug or a manual edit would)
    await mongoose.connection
      .collection("split_groups")
      .updateOne({ _id: new mongoose.Types.ObjectId(g.id), "members._id": new mongoose.Types.ObjectId(g.m.d) }, { $set: { "members.$.balanceMinor": 0 } });
    await mongoose.connection
      .collection("split_groups")
      .updateOne({ _id: new mongoose.Types.ObjectId(g.id), "members._id": new mongoose.Types.ObjectId(g.m.c) }, { $set: { "members.$.balanceMinor": 7 } });
    // c: ledger 0, cache 7 → drift; nothing changes except the lock
    const before = await h.counts(g.id);
    ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("c")).set("Idempotency-Key", newKey()).send({}), 423, "GROUP_LOCKED");
    const group = await h.SplitGroup.findById(g.id).lean();
    assert.equal(group.financialLock.state, "locked");
    assert.equal(group.financialLock.reason, "cache_drift");
    assert.equal(group.members.find((m) => String(m._id) === g.m.c).status, "active");
    const after = await h.counts(g.id);
    assert.equal(after.entries, before.entries);
    // money writes are now refused; reads continue
    ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "Blocked" })), 423, "GROUP_LOCKED");
    ok(await h.api().get(`${base}/groups/${g.id}/expenses`).set(h.as("a")), 200);
  });

  test("a member whose own expenses net to exactly zero may leave", async () => {
    const g = await h.group();
    // d pays 500 for a+d, a pays 500 for a+d → d's ledger Σ = 0 although d is involved twice
    ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "One", amountMinor: 500, payers: [{ memberId: g.m.d, paidMinor: 500 }], splitInput: { participants: [g.m.a, g.m.d] } })), 201);
    ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "Two", amountMinor: 500, payers: [{ memberId: g.m.a, paidMinor: 500 }], splitInput: { participants: [g.m.a, g.m.d] } })), 201);
    ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("d")).set("Idempotency-Key", newKey()).send({}), 200);
    await reconcile(g.id);
  });

  test("former member: read-only, sees only involving expenses, amounts frozen", async () => {
    const g = await h.group();
    // c pays 300 for a+c, a pays 300 for a+c → c nets 0 but is involved in both
    const e1 = ok(
      await h.create("c", g.id, h.expenseBody(g.m, { description: "E1", amountMinor: 300, payers: [{ memberId: g.m.c, paidMinor: 300 }], splitInput: { participants: [g.m.a, g.m.c] } })),
      201
    ).data.expense;
    ok(
      await h.create("a", g.id, h.expenseBody(g.m, { description: "E2", amountMinor: 300, payers: [{ memberId: g.m.a, paidMinor: 300 }], splitInput: { participants: [g.m.a, g.m.c] } })),
      201
    );
    const other = ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "Not C", splitInput: { participants: [g.m.a, g.m.b] } })), 201).data.expense;
    ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("c")).set("Idempotency-Key", newKey()).send({}));

    const list = ok(await h.api().get(`${base}/groups/${g.id}/expenses`).set(h.as("c"))).data;
    assert.deepEqual(list.items.map((x) => x.description).sort(), ["E1", "E2"]);
    ok(await h.api().get(`${base}/groups/${g.id}/expenses/${other.id}`).set(h.as("c")), 404);
    assert.equal(list.items[0].permissions.canEdit, false);

    ok(await h.create("c", g.id, h.expenseBody(g.m)), 403, "READ_ONLY_FORMER_MEMBER");
    ok(await h.edit("c", g.id, e1.id, h.editable(e1, { description: "x" })), 403, "READ_ONLY_FORMER_MEMBER");
    ok(await h.api().post(`${base}/preview`).set(h.as("c")).send({ groupId: g.id, amountMinor: 100, currency: "INR", payers: [{ memberId: g.m.a, paidMinor: 100 }], splitMethod: "equal", splitInput: { participants: [g.m.a] } }), 403);

    // owner may change descriptive fields; c's amounts stay; changing them is MEMBER_INACTIVE
    ok(await h.edit("a", g.id, e1.id, h.editable(e1, { description: "E1 renamed" })));
    const fresh = ok(await h.api().get(`${base}/groups/${g.id}/expenses/${e1.id}`).set(h.as("a"))).data;
    ok(await h.edit("a", g.id, e1.id, h.editable(fresh, { amountMinor: 400, payers: [{ memberId: g.m.c, paidMinor: 400 }] })), 422, "MEMBER_INACTIVE");
    ok(await h.edit("a", g.id, e1.id, h.editable(fresh, { payers: [{ memberId: g.m.a, paidMinor: 300 }] })), 422, "MEMBER_INACTIVE");
    ok(await h.del("a", g.id, e1.id, fresh.version), 422, "MEMBER_INACTIVE");
    ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "With c", splitInput: { participants: [g.m.a, g.m.c] } })), 422, "MEMBER_INACTIVE");
    await reconcile(g.id);
  });
});

describe("lock and archive gates", () => {
  test("locked group refuses every money write with 423 and stores nothing", async () => {
    const g = await h.group();
    const e = ok(await h.create("a", g.id, h.expenseBody(g.m)), 201).data.expense;
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    const before = await h.counts(g.id);
    ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "New" })), 423, "GROUP_LOCKED");
    ok(await h.edit("a", g.id, e.id, h.editable(e, { description: "x" })), 423, "GROUP_LOCKED");
    ok(await h.del("a", g.id, e.id, 1), 423, "GROUP_LOCKED");
    assert.deepEqual(await h.counts(g.id), before);
    // reads still work
    ok(await h.api().get(`${base}/groups/${g.id}/expenses/${e.id}`).set(h.as("b")));
  });

  test("archived group refuses with 423 GROUP_ARCHIVED", async () => {
    const g = await h.group();
    ok(await h.api().post(`${base}/groups/${g.id}/archive`).set(h.as("a")).send({}));
    ok(await h.create("a", g.id, h.expenseBody(g.m)), 423, "GROUP_ARCHIVED");
  });
});

describe("atomicity — failed writes roll back everything", () => {
  const scenarios = [
    ["activity insert fails", () => activityService.failNextActivityInsertForTest(), 500],
    ["ledger write fails", () => ledgerService.failNextAppendForTest("error"), 500],
  ];
  for (const [name, inject, status] of scenarios) {
    test(`${name}: create, edit, delete, restore leave no trace; the key stays usable`, async () => {
      const g = await h.group();
      const e = ok(await h.create("a", g.id, h.expenseBody(g.m)), 201).data.expense;
      const snapshot = await h.counts(g.id);

      const key = newKey();
      inject();
      assert.equal((await h.create("a", g.id, h.expenseBody(g.m, { description: "New" }), key)).status, status);
      assert.deepEqual(await h.counts(g.id), snapshot);
      ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "New" }), key), 201);

      const after = await h.counts(g.id);
      inject();
      assert.equal((await h.edit("a", g.id, e.id, h.editable(e, { description: "x" }))).status, status);
      assert.deepEqual(await h.counts(g.id), after);
      inject();
      assert.equal((await h.del("a", g.id, e.id, 1)).status, status);
      assert.deepEqual(await h.counts(g.id), after);
      const deleted = ok(await h.del("a", g.id, e.id, 1)).data.expense;
      const afterDelete = await h.counts(g.id);
      inject();
      assert.equal((await h.restore("a", g.id, e.id, deleted.version)).status, status);
      assert.deepEqual(await h.counts(g.id), afterDelete);
      await reconcile(g.id);
    });
  }

  test("ledger invariant failure rolls back and locks the group", async () => {
    const g = await h.group();
    ok(await h.create("a", g.id, h.expenseBody(g.m)), 201);
    const snapshot = await h.counts(g.id);
    ledgerService.failNextAppendForTest("invariant");
    assert.equal((await h.create("a", g.id, h.expenseBody(g.m, { description: "Boom" }))).status, 500);
    // everything rolled back; the only new record is the lock's own activity (written after the abort)
    assert.deepEqual(await h.counts(g.id), { ...snapshot, activities: snapshot.activities + 1 });
    const lockActivity = await h.SplitActivity.findOne({ group: g.id }).sort({ _id: -1 }).lean();
    assert.equal(lockActivity.action, "group_locked");
    const group = await h.SplitGroup.findById(g.id).lean();
    assert.equal(group.financialLock.state, "locked");
    ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "After" })), 423, "GROUP_LOCKED");
  });

  test("ledger entries and revisions are immutable", async () => {
    const g = await h.group();
    ok(await h.create("a", g.id, h.expenseBody(g.m)), 201);
    await assert.rejects(h.SplitLedgerEntry.updateOne({ group: g.id }, { $set: { sequence: 99 } }));
    await assert.rejects(h.SplitLedgerEntry.deleteOne({ group: g.id }));
    await assert.rejects(h.SplitExpenseRevision.updateOne({ group: g.id }, { $set: { reason: "x" } }));
    // only the purge of one deleted group ({ group } exactly) may bulk-delete; anything else is refused
    await assert.rejects(h.SplitExpenseRevision.deleteMany({ group: g.id, version: 1 }));
    await assert.rejects(h.SplitLedgerEntry.deleteMany({}));
    await assert.rejects(h.SplitLedgerEntry.findOneAndUpdate({ group: g.id }, { $set: { kind: "correction" } }));
    await assert.rejects(h.SplitExpenseRevision.replaceOne({ group: g.id }, { group: g.id }));
    const entry = await h.SplitLedgerEntry.findOne({ group: g.id });
    entry.postings = [];
    await assert.rejects(entry.save());
    assert.equal(await h.SplitLedgerEntry.countDocuments({ group: g.id }), 1);
  });
});

describe("verified balances in group responses (cache is never shown unchecked)", () => {
  const getGroup = (who, id) => h.api().get(`${base}/groups/${id}`).set(h.as(who));
  const listGroups = (who) => h.api().get(`${base}/groups`).set(h.as(who));
  const corrupt = (groupId, memberId, value) =>
    mongoose.connection
      .collection("split_groups")
      .updateOne(
        { _id: new mongoose.Types.ObjectId(groupId), "members._id": new mongoose.Types.ObjectId(memberId) },
        { $set: { "members.$.balanceMinor": value } }
      );

  test("consistent cache → ledger-derived balances marked verified", async () => {
    const g = await h.group();
    ok(await h.create("a", g.id, h.expenseBody(g.m)), 201); // a +60000, b −30000, c −30000
    const view = ok(await getGroup("b", g.id)).data;
    assert.equal(view.balanceStatus, "verified");
    assert.deepEqual(view.me, { ...view.me, balanceMinor: -30000, balanceStatus: "verified" });
    assert.equal(view.members.find((m) => m.id === g.m.a).balanceMinor, 60000);
    const card = ok(await listGroups("a")).data.find((x) => x.id === g.id);
    assert.equal(card.myBalanceMinor, 60000);
    assert.equal(card.balanceStatus, "verified");
  });

  test("offsetting drift (cache still sums to zero) → no figure, unverified, group locked", async () => {
    const g = await h.group();
    ok(await h.create("a", g.id, h.expenseBody(g.m)), 201);
    // move 5 paise between b and c in the cache only: Σ cache stays 0, so no write-time check would notice
    await corrupt(g.id, g.m.b, -29995);
    await corrupt(g.id, g.m.c, -30005);
    const view = ok(await getGroup("b", g.id)).data;
    assert.equal(view.balanceStatus, "unverified");
    assert.equal(view.me.balanceMinor, null);
    assert.equal(view.me.balanceStatus, "unverified");
    assert.ok(view.members.every((m) => m.balanceMinor === null), "no member figure is shown either");
    const stored = await h.SplitGroup.findById(g.id).lean();
    // Phase 4 (S5): message, public reference and date only
    assert.deepEqual(view.financialLock, {
      locked: true,
      message: "Balances are being verified. Changes are paused.",
      reference: stored.financialLock.publicRef,
      since: stored.financialLock.lockedAt.toISOString().slice(0, 10),
    });
    assert.equal(stored.financialLock.state, "locked");
    assert.equal(stored.financialLock.reason, "cache_drift");
    // the corrupt value is never returned anywhere
    assert.doesNotMatch(JSON.stringify(view), /-29995|-30005/);
    ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "Blocked" })), 423, "GROUP_LOCKED");
  });

  test("groups list: only the drifted group is unverified; others stay verified; one viewer's drift is detected", async () => {
    const good = await h.group();
    const bad = await h.group();
    ok(await h.create("a", good.id, h.expenseBody(good.m)), 201);
    ok(await h.create("a", bad.id, h.expenseBody(bad.m)), 201);
    await corrupt(bad.id, bad.m.a, 1);
    const cards = ok(await listGroups("a")).data;
    const goodCard = cards.find((x) => x.id === good.id);
    const badCard = cards.find((x) => x.id === bad.id);
    assert.deepEqual([goodCard.myBalanceMinor, goodCard.balanceStatus], [60000, "verified"]);
    assert.deepEqual([badCard.myBalanceMinor, badCard.balanceStatus], [null, "unverified"]);
    assert.equal(badCard.financialLock.locked, true);
    assert.equal((await h.SplitGroup.findById(bad.id).lean()).financialLock.state, "locked");
    assert.equal((await h.SplitGroup.findById(good.id).lean()).financialLock.state, "unlocked");
  });

  test("a cache that says 0 while the ledger says otherwise is not shown as settled", async () => {
    const g = await h.group();
    ok(await h.create("a", g.id, h.expenseBody(g.m)), 201);
    await corrupt(g.id, g.m.c, 0);
    const view = ok(await getGroup("c", g.id)).data;
    assert.equal(view.me.balanceMinor, null);
    assert.equal(view.me.balanceStatus, "unverified");
  });

  test("idempotent replays of group actions also carry verified balances", async () => {
    const g = await h.group();
    const key = newKey();
    const first = ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("d")).set("Idempotency-Key", key).send({})).data;
    const replay = ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("d")).set("Idempotency-Key", key).send({})).data;
    for (const view of [first, replay]) {
      assert.equal(view.me.balanceStatus, "verified");
      assert.equal(view.me.balanceMinor, 0);
    }
  });

  test("reads racing writes never produce a false 'unverified' (snapshot at ledgerSeq)", async () => {
    const g = await h.group();
    const writes = Array.from({ length: 10 }, (_, i) =>
      h.createRetrying(i % 2 ? "a" : "b", g.id, h.expenseBody(g.m, { description: `Race ${i}`, amountMinor: 1000 + i, payers: [{ memberId: g.m.c, paidMinor: 1000 + i }] }))
    );
    const reads = Array.from({ length: 20 }, (_, i) => (i % 2 ? getGroup("a", g.id) : listGroups("c")));
    const results = await Promise.all([...writes, ...reads]);
    for (const res of results.slice(0, 10)) ok(res, 201);
    for (const res of results.slice(10)) {
      const body = ok(res).data;
      const view = Array.isArray(body) ? body.find((x) => x.id === g.id) : body;
      assert.equal(view.balanceStatus, "verified", JSON.stringify(view));
    }
    assert.equal((await h.SplitGroup.findById(g.id).lean()).financialLock.state, "unlocked");
    await reconcile(g.id);
  });
});

describe("ledger index and schema integrity", () => {
  const entryDoc = (groupId, overrides = {}) => ({
    group: new mongoose.Types.ObjectId(groupId),
    sequence: 1,
    kind: "expense",
    source: { type: "expense", id: new mongoose.Types.ObjectId(), version: 1 },
    reverses: null,
    postings: [],
    edges: [],
    currency: "INR",
    ...overrides,
  });

  test("the source index is a full unique index (no partial filter)", async () => {
    const indexes = await mongoose.connection.collection("split_ledger_entries").indexes();
    const idx = indexes.find((i) => i.key["source.id"] === 1);
    assert.ok(idx, "index exists");
    assert.equal(idx.unique, true);
    assert.equal(idx.partialFilterExpression, undefined);
    assert.deepEqual(Object.keys(idx.key), ["source.type", "source.id", "source.version", "kind"]);
  });

  test("every application entry has a complete source; posting or reversing a version twice is impossible", async () => {
    const g = await h.group();
    const e = ok(await h.create("a", g.id, h.expenseBody(g.m)), 201).data.expense;
    const edited = ok(await h.edit("a", g.id, e.id, h.editable(e, { description: "Edited" }))).data.expense;
    ok(await h.del("a", g.id, e.id, edited.version));
    const entries = await mongoose.connection.collection("split_ledger_entries").find({ group: new mongoose.Types.ObjectId(g.id) }).toArray();
    assert.equal(entries.length, 4); // v1, reversal v1, v2, reversal v2
    for (const entry of entries) {
      assert.ok(entry.source.id instanceof mongoose.Types.ObjectId);
      assert.ok(["expense", "settlement", "recovery"].includes(entry.source.type));
      assert.ok(Number.isSafeInteger(entry.source.version) && entry.source.version >= 1);
    }
    const raw = mongoose.connection.collection("split_ledger_entries");
    for (const entry of entries) {
      // even a raw driver insert (bypassing Mongoose) of the same source/version/kind is refused by MongoDB
      const { _id, ...copy } = entry;
      assert.ok(_id);
      await assert.rejects(raw.insertOne({ ...copy, sequence: 1000 + entry.sequence }), (err) => err.code === 11000);
    }
    await reconcile(g.id);
  });

  test("the schema refuses entries that could slip past the index", async () => {
    const g = await h.group();
    const bad = [
      { source: undefined },
      { source: { type: "expense", version: 1 } },
      { source: { type: "other", id: new mongoose.Types.ObjectId(), version: 1 } },
      { source: { type: "expense", id: new mongoose.Types.ObjectId(), version: 0 } },
      { source: { type: "expense", id: new mongoose.Types.ObjectId(), version: 1.5 } },
      { source: { type: "expense", id: new mongoose.Types.ObjectId() } },
      { kind: "made_up" },
      { kind: undefined },
      { sequence: 0 },
      { sequence: 2.5 },
      { currency: undefined },
      { postings: [{ member: new mongoose.Types.ObjectId(), deltaMinor: 5 }] }, // doesn't sum to zero
    ];
    for (const overrides of bad) {
      await assert.rejects(h.SplitLedgerEntry.create(entryDoc(g.id, overrides)), (err) => err.name === "ValidationError", JSON.stringify(overrides));
    }
    assert.equal(await h.SplitLedgerEntry.countDocuments({ group: g.id }), 0);
  });
});

describe("concurrency", () => {
  test("parallel creates in one group → gapless ledger, correct cache", async () => {
    const g = await h.group();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        h.createRetrying(i % 2 ? "a" : "b", g.id, h.expenseBody(g.m, { description: `P${i}`, amountMinor: 1000 + i, payers: [{ memberId: g.m.c, paidMinor: 1000 + i }] }))
      )
    );
    for (const res of results) ok(res, 201);
    const { group } = await reconcile(g.id);
    assert.equal(group.ledgerSeq, 12);
  });

  test("parallel edits of one version → exactly one wins, others 409", async () => {
    const g = await h.group();
    const e = ok(await h.create("a", g.id, h.expenseBody(g.m)), 201).data.expense;
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        h.edit(i % 2 ? "a" : "b", g.id, e.id, h.editable(e, { amountMinor: 2000 + i, payers: [{ memberId: g.m.a, paidMinor: 2000 + i }] }))
      )
    );
    assert.equal(results.filter((r) => r.status === 200).length, 1, JSON.stringify(results.map((r) => r.body.code)));
    for (const res of results.filter((r) => r.status !== 200)) assert.equal(res.body.code, "EXPENSE_CONFLICT");
    await reconcile(g.id);
  });

  test("delete racing an edit → one wins, state stays consistent", async () => {
    const g = await h.group();
    const e = ok(await h.create("a", g.id, h.expenseBody(g.m)), 201).data.expense;
    const [edit, del] = await Promise.all([h.edit("a", g.id, e.id, h.editable(e, { description: "edited" })), h.del("b", g.id, e.id, 1)]);
    assert.equal([edit.status, del.status].filter((s) => s === 200).length, 1);
    await reconcile(g.id);
  });
});

describe("randomized simulation (500 operations)", () => {
  test("random create/edit/delete/restore keeps every invariant", { timeout: 240000 }, async () => {
    const g = await h.group("a", ["b", "c", "d"]);
    const rnd = createRandom(20261208);
    const members = [g.m.a, g.m.b, g.m.c, g.m.d];
    const actors = ["a", "b"]; // owner and admin may edit anything
    const known = [];
    const pick = (list) => list[rnd.int(0, list.length - 1)];
    const subset = () => {
      const chosen = members.filter(() => rnd.int(0, 1) === 1);
      return chosen.length ? chosen : [pick(members)];
    };
    const randomBody = (i) => {
      const amountMinor = rnd.int(1, 5000000);
      const participants = subset();
      const payer = pick(members);
      const methods = ["equal", "shares", "exact"];
      const method = pick(methods);
      let splitInput;
      if (method === "equal") splitInput = { participants };
      else if (method === "shares") splitInput = { shares: participants.map((memberId) => ({ memberId, shareUnits: rnd.int(1, 500) })) };
      else {
        // exact: give everything to the last participant, rest random but bounded
        let left = amountMinor;
        const exact = participants.map((memberId, index) => {
          const value = index === participants.length - 1 ? left : rnd.int(0, left);
          left -= value;
          return { memberId, amountMinor: value };
        });
        splitInput = { exact: exact.filter((x) => x.amountMinor > 0) };
        if (splitInput.exact.length === 0) splitInput = { participants };
      }
      return h.expenseBody(g.m, {
        description: `R${i}`,
        amountMinor,
        payers: [{ memberId: payer, paidMinor: amountMinor }],
        splitMethod: splitInput.participants ? "equal" : method,
        splitInput,
        confirmDuplicate: true,
      });
    };

    let applied = 0;
    for (let i = 0; i < 500; i += 1) {
      const op = known.length === 0 ? 0 : rnd.int(0, 9);
      const who = pick(actors);
      let res;
      if (op <= 3) {
        res = await h.create(who, g.id, randomBody(i));
        if (res.status === 201) known.push(res.body.data.expense);
      } else {
        const index = rnd.int(0, known.length - 1);
        const current = known[index];
        if (op <= 6 && current.status === "active") {
          const body = randomBody(i);
          delete body.confirmDuplicate;
          res = await h.edit(who, g.id, current.id, { ...body, version: current.version });
        } else if (current.status === "active") {
          res = await h.del(who, g.id, current.id, current.version);
        } else {
          res = await h.restore(who, g.id, current.id, current.version);
        }
        if (res.status === 200) known[index] = res.body.data.expense;
      }
      // amounts that can't be split (e.g. min-share) are legitimate refusals
      assert.ok([200, 201, 422].includes(res.status), `op ${i}: ${JSON.stringify(res.body)}`);
      if (res.status !== 422) applied += 1;
      if (i % 100 === 99) await reconcile(g.id);
    }
    assert.ok(applied > 400, `most operations should apply (${applied})`);
    await reconcile(g.id);
  });
});

describe("preview (C1, D2)", () => {
  const preview = (who, body) => h.api().post(`${base}/preview`).set(h.as(who)).send(body);

  test("computes with the engine; payersEqually; nothing stored", async () => {
    const g = await h.group();
    const before = await h.counts(g.id);
    const res = ok(
      await preview("b", { groupId: g.id, amountMinor: 1000, currency: "INR", payersEqually: [g.m.a, g.m.b, g.m.c], splitMethod: "equal", splitInput: { participants: [g.m.a, g.m.b, g.m.c] } })
    ).data;
    assert.deepEqual(res.payers.map((p) => p.paidMinor).sort(), [333, 333, 334]);
    assert.equal(res.shares.reduce((sum, s) => sum + s.shareMinor, 0), 1000);
    assert.equal(res.nets.reduce((sum, n) => sum + n.netMinor, 0), 0);
    assert.deepEqual(await h.counts(g.id), before);
  });

  test("refusals keep their codes and remainder details", async () => {
    const g = await h.group();
    const res = await preview("a", {
      groupId: g.id,
      amountMinor: 1000,
      currency: "INR",
      payers: [{ memberId: g.m.a, paidMinor: 1000 }],
      splitMethod: "exact",
      splitInput: { exact: [{ memberId: g.m.a, amountMinor: 400 }] },
    });
    assert.equal(res.status, 422);
    assert.equal(typeof res.body.details.differenceMinor, "number", JSON.stringify(res.body));

    ok(await preview("a", { groupId: g.id, amountMinor: 1, currency: "INR", payers: [{ memberId: "zz", paidMinor: 1 }], splitMethod: "equal", splitInput: { participants: ["zz"] } }), 422, "MEMBER_NOT_IN_GROUP");
    ok(await preview("e", { groupId: g.id, amountMinor: 1, currency: "INR", payers: [{ memberId: g.m.a, paidMinor: 1 }], splitMethod: "equal", splitInput: { participants: [g.m.a] } }), 404);
    ok(await preview("a", { groupId: g.id, amountMinor: 1, currency: "INR", splitMethod: "equal", splitInput: { participants: [g.m.a] } }), 400);
  });

  test("preview is rate limited per user (standard headers present)", async () => {
    const g = await h.group();
    const res = await preview("a", { groupId: g.id, amountMinor: 100, currency: "INR", payers: [{ memberId: g.m.a, paidMinor: 100 }], splitMethod: "equal", splitInput: { participants: [g.m.a] } });
    ok(res);
    assert.ok(res.headers["ratelimit-policy"] || res.headers.ratelimit, "rate limit headers");
  });
});

describe("reads", () => {
  test("list paginates by date then id with a cursor", async () => {
    const g = await h.group();
    for (let i = 0; i < 5; i += 1) {
      ok(await h.create("a", g.id, h.expenseBody(g.m, { description: `L${i}`, expenseDate: `2025-01-0${i + 1}` })), 201);
    }
    const page1 = ok(await h.api().get(`${base}/groups/${g.id}/expenses?limit=2`).set(h.as("c"))).data;
    assert.deepEqual(page1.items.map((x) => x.description), ["L4", "L3"]);
    const page2 = ok(await h.api().get(`${base}/groups/${g.id}/expenses?limit=2&cursor=${page1.nextCursor}`).set(h.as("c"))).data;
    assert.deepEqual(page2.items.map((x) => x.description), ["L2", "L1"]);
    const page3 = ok(await h.api().get(`${base}/groups/${g.id}/expenses?limit=2&cursor=${page2.nextCursor}`).set(h.as("c"))).data;
    assert.deepEqual(page3.items.map((x) => x.description), ["L0"]);
    assert.equal(page3.nextCursor, null);
    ok(await h.api().get(`${base}/groups/${g.id}/expenses?limit=99`).set(h.as("c")), 400);
    ok(await h.api().get(`${base}/groups/${g.id}/expenses?cursor=%%%`).set(h.as("c")), 400);
  });
});
