/**
 * Split & Settle Phase 4, Step 4.3 — reconciliation (phase-4 plan §4,
 * §7, §10): R01–R16 over the L/K/D/E views, snapshot reads that fail
 * closed, append-only failure reports, locks with incident and public
 * reference, stale/fenced results never recorded, and the Step 4.2
 * redaction still in force after a reconciliation lock.
 *
 * Corruption is injected with the raw driver (as a tamperer would; the
 * models refuse to change ledger history). Cases a unique index makes
 * impossible in the database are covered by the pure-core tests.
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile: oracle } = require("./helpers/reconcile");

const h = createHarness();
const { base } = h;
let svc, core, SplitReconciliationReport, lockService;

before(async () => {
  await h.start();
  svc = require("../../src/services/split/reconciliation.service.js");
  core = require("../../src/services/split/reconciliationCore.js");
  lockService = require("../../src/services/split/lock.service.js");
  SplitReconciliationReport = require("../../src/models/split/SplitReconciliationReport.js");
  await SplitReconciliationReport.init();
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
const db = () => mongoose.connection;
const col = (name) => db().collection(name);
const codesOf = (run) => [...new Set(run.result.findings.map((f) => f.code))].sort();
const failingCodes = (run) => [...new Set(run.result.findings.filter((f) => f.severity !== "warning").map((f) => f.code))].sort();

/** A group with every split method, multiple payers, an edit, a delete, a restore and a former member. */
const richGroup = async () => {
  const g = await h.group("a", ["b", "c", "d", "e"]);
  const { m } = g;
  const ex = {};
  ex.equal = (await h.created("a", g.id, h.expenseBody(m, { description: "Equal", amountMinor: 100001, payers: [{ memberId: m.a, paidMinor: 60000 }, { memberId: m.b, paidMinor: 40001 }], splitInput: { participants: [m.a, m.b, m.c] } }))).expense;
  ex.exact = (await h.created("a", g.id, h.expenseBody(m, { description: "Exact", amountMinor: 10000, payers: [{ memberId: m.c, paidMinor: 10000 }], splitMethod: "exact", splitInput: { exact: [{ memberId: m.a, amountMinor: 2500 }, { memberId: m.e, amountMinor: 7500 }] } }))).expense;
  ex.percent = (await h.created("a", g.id, h.expenseBody(m, { description: "Percent", amountMinor: 9999, payers: [{ memberId: m.e, paidMinor: 9999 }], splitMethod: "percentage", splitInput: { percent: [{ memberId: m.a, bps: 3333 }, { memberId: m.b, bps: 3333 }, { memberId: m.e, bps: 3334 }] } }))).expense;
  ex.shares = (await h.created("a", g.id, h.expenseBody(m, { description: "Shares", amountMinor: 70000, payers: [{ memberId: m.e, paidMinor: 1 }, { memberId: m.b, paidMinor: 69999 }], splitMethod: "shares", splitInput: { shares: [{ memberId: m.a, shareUnits: 150 }, { memberId: m.c, shareUnits: 100 }, { memberId: m.e, shareUnits: 50 }] } }))).expense;
  ex.itemized = (
    await h.created(
      "a",
      g.id,
      h.expenseBody(m, {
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
      })
    )
  ).expense;
  // d pays for a and d, then a pays the same back: d nets to zero and leaves (former member)
  await h.created("a", g.id, h.expenseBody(m, { description: "D pays", amountMinor: 300, payers: [{ memberId: m.d, paidMinor: 300 }], splitInput: { participants: [m.a, m.d] } }));
  await h.created("a", g.id, h.expenseBody(m, { description: "A pays", amountMinor: 300, payers: [{ memberId: m.a, paidMinor: 300 }], splitInput: { participants: [m.a, m.d] } }));
  ex.equal = ok(await h.edit("a", g.id, ex.equal.id, h.editable(ex.equal, { amountMinor: 100002, payers: [{ memberId: m.a, paidMinor: 60000 }, { memberId: m.b, paidMinor: 40002 }] }))).data.expense;
  ex.percent = ok(await h.del("a", g.id, ex.percent.id, 1)).data.expense; // deleted
  ex.shares = ok(await h.del("a", g.id, ex.shares.id, 1)).data.expense;
  ex.shares = ok(await h.restore("a", g.id, ex.shares.id, 2)).data.expense; // restored
  ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("d")).set("Idempotency-Key", newKey()).send({}));
  return { ...g, ex };
};

const rawGroup = (id) => col("split_groups").findOne({ _id: oid(id) });
const entriesOf = (id) => col("split_ledger_entries").find({ group: oid(id) }).sort({ sequence: 1 }).toArray();

/** Appends a balanced raw entry at ledgerSeq + 1 and keeps sequence and cache consistent (only `kind`/source is wrong). */
const appendRaw = async (groupId, { kind, sourceType, postings, edges, reverses = null, cache = true }) => {
  const group = await rawGroup(groupId);
  const sequence = group.ledgerSeq + 1;
  const doc = {
    _id: new mongoose.Types.ObjectId(),
    group: oid(groupId),
    sequence,
    kind,
    source: { type: sourceType, id: new mongoose.Types.ObjectId(), version: 1 },
    reverses,
    postings: postings.map(([member, deltaMinor]) => ({ member: oid(member), deltaMinor })),
    edges: edges.map(([from, to, amountMinor]) => ({ from: oid(from), to: oid(to), amountMinor })),
    currency: "INR",
    actorUser: null,
    createdAt: new Date(),
  };
  await col("split_ledger_entries").insertOne(doc);
  await col("split_groups").updateOne({ _id: oid(groupId) }, { $set: { ledgerSeq: sequence } });
  if (cache) {
    for (const [member, delta] of postings) {
      await col("split_groups").updateOne({ _id: oid(groupId), "members._id": oid(member) }, { $inc: { "members.$.balanceMinor": delta } });
    }
  }
  return doc;
};

const reconcileAndRecord = async (groupId) => {
  const run = await svc.reconcileGroup(groupId);
  const recorded = await svc.recordResult(run);
  return { run, recorded };
};

/* ================================================================== */

describe("clean groups", () => {
  test("every split method, multiple payers, edit, delete, restore, former member: clean; L = K = E; D = L", async () => {
    const g = await richGroup();
    await oracle(g.id); // the independent Phase 3 test reconciler agrees
    const run = await svc.reconcileGroup(g.id);
    assert.equal(run.status, "clean", JSON.stringify(run.result && run.result.findings));
    const { vectors } = run.result.report;
    assert.deepEqual(vectors.K, vectors.L);
    assert.deepEqual(vectors.E, vectors.L);
    assert.deepEqual(vectors.D, vectors.L, "no corrections: documents explain the whole ledger");
    const stored = await rawGroup(g.id);
    assert.equal(run.result.sequence, stored.ledgerSeq);
    assert.equal(run.result.report.entryCount, stored.ledgerSeq);
    assert.equal(run.result.lockReason, null);
    assert.equal(run.result.findings.length, 0);
    // the former member is in the vectors with zero
    assert.equal(vectors.L.find((x) => x.member === g.m.d).minor, 0);
  });

  test("deterministic: two runs and the pure core over the same data give the same report hash", async () => {
    const g = await richGroup();
    const one = await svc.reconcileGroup(g.id);
    const two = await svc.reconcileGroup(g.id);
    assert.equal(one.result.reportHash, two.result.reportHash);
    assert.equal(one.result.reportText, two.result.reportText);
    const group = await rawGroup(g.id);
    // entries fed in reverse order: the pure core sorts them
    const pure = core.reconcileModel({
      group,
      entries: (await entriesOf(g.id)).reverse(),
      expenses: await col("split_expenses").find({ group: oid(g.id) }).toArray(),
    });
    assert.equal(pure.reportHash, one.result.reportHash);
    assert.match(one.result.reportHash, /^[a-f0-9]{64}$/);
  });

  test("report body: member ids and figures only — no names, emails, descriptions or timestamps", async () => {
    const g = await richGroup();
    const { result } = await svc.reconcileGroup(g.id);
    for (const forbidden of ["Asha", "Bala", "example.test", "Itemized", "Pizza", "createdAt", "T00:", /\d{4}-\d{2}-\d{2}T/]) {
      if (forbidden instanceof RegExp) assert.doesNotMatch(result.reportText, forbidden);
      else assert.equal(result.reportText.includes(forbidden), false, forbidden);
    }
  });

  test("an empty group is clean; recording sets lastReconciled and the balances endpoint says verified", async () => {
    const g = await h.group("a", ["b", "c"]);
    const before = ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("b"))).data;
    assert.equal(before.reconciliation.state, "verified"); // S = 0
    await h.created("a", g.id, h.expenseBody(g.m));
    assert.equal(ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("b"))).data.reconciliation.state, "checking");
    const { run, recorded } = await reconcileAndRecord(g.id);
    assert.equal(run.status, "clean");
    assert.deepEqual(recorded, { recorded: true, outcome: "clean" });
    const stored = await rawGroup(g.id);
    assert.equal(stored.lastReconciled.sequence, 1);
    assert.equal(stored.lastReconciled.reportHash, run.result.reportHash);
    assert.equal(stored.lastReconciled.reportId, null, "a clean run stores no report");
    assert.equal(stored.lastReconciledSeq, 1);
    assert.equal(stored.financialLock.state, "unlocked");
    assert.equal(await SplitReconciliationReport.countDocuments({ group: oid(g.id) }), 0);
    const after = ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("b"))).data;
    assert.equal(after.reconciliation.state, "verified");
  });

  test("R15 expenseCount mismatch is a warning only: still clean, never locks (R5)", async () => {
    const g = await h.group("a", ["b", "c"]);
    await h.created("a", g.id, h.expenseBody(g.m));
    await col("split_groups").updateOne({ _id: oid(g.id) }, { $inc: { expenseCount: 3 } });
    const { run, recorded } = await reconcileAndRecord(g.id);
    assert.equal(run.status, "clean");
    assert.deepEqual(codesOf(run), ["R15"]);
    assert.equal(run.result.findings[0].severity, "warning");
    assert.equal(recorded.outcome, "clean");
    assert.equal((await rawGroup(g.id)).financialLock.state, "unlocked");
  });
});

/* ================================================================== */

describe("corruption: every check fires and locks with the right reason", () => {
  /** [label, corrupt(g) → expected failing codes (subset) | exact list, expected reason] */
  const cases = [
    [
      "R13 offsetting cache errors (+100/−100) → cache_drift only",
      async (g) => {
        await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.b) }, { $inc: { "members.$.balanceMinor": 100 } });
        await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.c) }, { $inc: { "members.$.balanceMinor": -100 } });
      },
      { exact: ["R13"], reason: "cache_drift" },
    ],
    [
      "R13 one cached balance off by one paisa → cache_drift",
      async (g) => col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.e) }, { $inc: { "members.$.balanceMinor": 1 } }),
      { exact: ["R13"], reason: "cache_drift" },
    ],
    [
      "R01 a missing entry (gap)",
      async (g) => {
        const [first] = await entriesOf(g.id);
        await col("split_ledger_entries").deleteOne({ _id: first._id });
      },
      { includes: ["R01"], reason: "reconciliation_failed" },
    ],
    [
      "R01 an entry beyond ledgerSeq (balanced, cache untouched)",
      async (g) => {
        const group = await rawGroup(g.id);
        await col("split_ledger_entries").insertOne({
          group: oid(g.id),
          sequence: group.ledgerSeq + 1,
          kind: "expense",
          source: { type: "expense", id: oid(g.ex.exact.id), version: 99 },
          reverses: null,
          postings: [{ member: oid(g.m.a), deltaMinor: 5 }, { member: oid(g.m.b), deltaMinor: -5 }],
          edges: [{ from: oid(g.m.b), to: oid(g.m.a), amountMinor: 5 }],
          currency: "INR",
        });
      },
      { includes: ["R01"], reason: "reconciliation_failed" },
    ],
    [
      "R02 a posting moved to someone outside the group (P6: structural, not cache_drift)",
      async (g) => {
        const entry = (await entriesOf(g.id)).find((e) => e.postings.some((p) => String(p.member) === g.m.c));
        const stranger = new mongoose.Types.ObjectId();
        await col("split_ledger_entries").updateOne(
          { _id: entry._id },
          {
            $set: {
              postings: entry.postings.map((p) => (String(p.member) === g.m.c ? { ...p, member: stranger } : p)),
              edges: entry.edges.map((e) => ({ ...e, from: String(e.from) === g.m.c ? stranger : e.from, to: String(e.to) === g.m.c ? stranger : e.to })),
            },
          }
        );
      },
      { includes: ["R02"], reason: "reconciliation_failed" },
    ],
    [
      "R02 currency changed on an entry",
      async (g) => col("split_ledger_entries").updateOne({ group: oid(g.id), sequence: 1 }, { $set: { currency: "USD" } }),
      { exact: ["R02"], reason: "reconciliation_failed" },
    ],
    [
      "R03/R11 a posting changed so the entry no longer sums to zero",
      async (g) => {
        const [first] = await entriesOf(g.id);
        await col("split_ledger_entries").updateOne({ _id: first._id }, { $inc: { "postings.0.deltaMinor": 1 } });
      },
      { includes: ["R03", "R11"], reason: "reconciliation_failed" },
    ],
    [
      "R04/R12 an edge amount changed",
      async (g) => {
        const [first] = await entriesOf(g.id);
        await col("split_ledger_entries").updateOne({ _id: first._id }, { $inc: { "edges.0.amountMinor": 7 } });
      },
      { includes: ["R04", "R12"], reason: "reconciliation_failed" },
    ],
    [
      "R05 a reversal pointed at another expense's entry",
      async (g) => {
        const entries = await entriesOf(g.id);
        const reversal = entries.find((e) => e.kind === "expense_reversal");
        const other = entries.find((e) => e.kind === "expense" && String(e.source.id) !== String(reversal.source.id));
        await col("split_ledger_entries").updateOne({ _id: reversal._id }, { $set: { reverses: other._id } });
      },
      { includes: ["R05"], reason: "reconciliation_failed" },
    ],
    [
      "R06 currentLedgerEntry pointing at a reversed (stale) entry",
      async (g) => {
        const stale = (await entriesOf(g.id)).find((e) => e.kind === "expense" && String(e.source.id) === g.ex.equal.id && e.source.version === 1);
        await col("split_expenses").updateOne({ _id: oid(g.ex.equal.id) }, { $set: { currentLedgerEntry: stale._id } });
      },
      { exact: ["R06"], reason: "reconciliation_failed" },
    ],
    [
      "R06 expense version moved ahead of its live entry",
      async (g) => col("split_expenses").updateOne({ _id: oid(g.ex.exact.id) }, { $inc: { version: 1 } }),
      { exact: ["R06"], reason: "reconciliation_failed" },
    ],
    [
      "R07 a deleted expense whose entry is no longer reversed (reversal removed, sequence kept)",
      async (g) => {
        const reversal = (await entriesOf(g.id)).find((e) => e.kind === "expense_reversal" && String(e.source.id) === g.ex.percent.id);
        // turn the reversal into an unrelated balanced correction so sequences stay intact
        await col("split_ledger_entries").updateOne({ _id: reversal._id }, { $set: { kind: "correction", reverses: null, source: { type: "recovery", id: new mongoose.Types.ObjectId(), version: 1 } } });
      },
      { includes: ["R07", "R09"], reason: "reconciliation_failed" },
    ],
    [
      "R08 stored amount, payers and shares tampered (totals still consistent)",
      async (g) => {
        const doc = await col("split_expenses").findOne({ _id: oid(g.ex.exact.id) });
        await col("split_expenses").updateOne(
          { _id: doc._id },
          { $set: { amountMinor: 10001, "payers.0.paidMinor": 10001, shares: [{ ...doc.shares[0], shareMinor: doc.shares[0].shareMinor + 1 }, doc.shares[1]] } }
        );
      },
      { exact: ["R08"], reason: "reconciliation_failed" },
    ],
    [
      "R08 split input tampered: the recalculation no longer matches the stored shares or the ledger",
      async (g) => col("split_expenses").updateOne({ _id: oid(g.ex.equal.id) }, { $set: { "splitInput.participants": [g.m.a, g.m.b] } }),
      { exact: ["R08"], reason: "reconciliation_failed" },
    ],
    [
      "R09 an expense document deleted (orphan ledger entries)",
      async (g) => col("split_expenses").deleteOne({ _id: oid(g.ex.exact.id) }),
      { exact: ["R09"], reason: "reconciliation_failed" },
    ],
    [
      "R09 a correction not listed by any recovery action (balanced, cache consistent)",
      async (g) => appendRaw(g.id, { kind: "correction", sourceType: "recovery", postings: [[g.m.a, 10], [g.m.b, -10]], edges: [[g.m.b, g.m.a, 10]] }),
      { exact: ["R09"], reason: "reconciliation_failed" },
    ],
    [
      "R10 a settlement entry without a settlement document",
      async (g) => appendRaw(g.id, { kind: "settlement", sourceType: "settlement", postings: [[g.m.a, 10], [g.m.b, -10]], edges: [[g.m.b, g.m.a, 10]] }),
      { exact: ["R10"], reason: "reconciliation_failed" },
    ],
    [
      "R14 a former member with a non-zero balance → reconciliation_failed",
      async (g) => col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.e) }, { $set: { "members.$.status": "left" } }),
      { exact: ["R14"], reason: "reconciliation_failed" },
    ],
  ];

  for (const [label, corrupt, expected] of cases) {
    test(label, async () => {
      const g = await richGroup();
      assert.equal((await svc.reconcileGroup(g.id)).status, "clean");
      await corrupt(g);
      const before = await rawGroup(g.id);
      const { run, recorded } = await reconcileAndRecord(g.id);
      assert.equal(run.status, "failed");
      const failing = failingCodes(run);
      if (expected.exact) assert.deepEqual(failing, expected.exact, JSON.stringify(run.result.findings, null, 1));
      for (const code of expected.includes || []) assert.ok(failing.includes(code), `${code} in ${failing}`);
      assert.equal(run.result.lockReason, expected.reason);

      // recorded: locked with a new incident and public reference, failure report stored
      assert.equal(recorded.outcome, "locked");
      assert.match(recorded.incidentId, lockService.INCIDENT_ID_PATTERN);
      assert.match(recorded.publicRef, lockService.PUBLIC_REF_PATTERN);
      const after = await rawGroup(g.id);
      assert.equal(after.financialLock.state, "locked");
      assert.equal(after.financialLock.reason, expected.reason);
      assert.equal(after.financialLock.lockedBy, "system");
      assert.equal(after.financialLock.incidentId, recorded.incidentId);
      assert.equal(after.financialLock.publicRef, recorded.publicRef);
      assert.equal(after.ledgerSeq, before.ledgerSeq, "reconciliation never writes the ledger");
      assert.deepEqual(after.members.map((x) => x.balanceMinor), before.members.map((x) => x.balanceMinor), "nor the cache");
      const report = await SplitReconciliationReport.findById(recorded.reportId).lean();
      assert.equal(report.purpose, "failure");
      assert.equal(report.sequence, before.ledgerSeq);
      assert.equal(report.reportHash, run.result.reportHash);
      assert.equal(report.report, run.result.reportText);
      assert.equal(report.incidentId, recorded.incidentId);
      assert.equal(report.publicRef, recorded.publicRef);
      // verification metadata never follows a failure
      assert.deepEqual(after.lastReconciled, before.lastReconciled);
      assert.equal(after.lastReconciledSeq, before.lastReconciledSeq);
      assert.deepEqual(after.lastReconciledAt, before.lastReconciledAt);
      const balances = ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("b"))).data;
      assert.equal(balances.reconciliation.state, "under_review");
      assert.doesNotMatch(JSON.stringify(balances), /INC-|reconciliation_failed|cache_drift/);
      // activity carries the public reference only
      const activity = await col("split_activities").findOne({ group: oid(g.id), action: "group_locked" });
      assert.equal(activity.summary.publicRef, recorded.publicRef);
      assert.deepEqual(Object.entries(activity.summary).filter(([k, v]) => k !== "publicRef" && v !== null), []);
      assert.doesNotMatch(JSON.stringify(activity), /INC-/);

      // Step 4.2 protections still hold: members see a redacted, locked group with the public reference only
      const view = ok(await h.api().get(`${base}/groups/${g.id}`).set(h.as("b"))).data;
      assert.equal(view.balanceStatus, "locked");
      assert.equal(view.financialLock.reference, recorded.publicRef);
      assert.ok(view.members.every((x) => x.balanceMinor === null));
      const text = JSON.stringify(view);
      assert.doesNotMatch(text, /INC-|reconciliation_failed|cache_drift|R0\d|R1\d/);
      const list = ok(await h.api().get(`${base}/groups/${g.id}/expenses`).set(h.as("b"))).data.items;
      assert.ok(list.every((x) => x.financialsHidden === true && x.amountMinor === null));
    });
  }

  test("R16 checkpoints (real, report-linked): a correct one passes, tampering with it or before it fails, beyond ledgerSeq fails", async () => {
    const { insertCheckpoint } = require("./helpers/checkpoints");
    const g = await richGroup();
    const { checkpoint } = await insertCheckpoint(await svc.reconcileGroup(g.id));
    const at = checkpoint.sequence;
    await h.created("a", g.id, h.expenseBody(g.m, { description: "After the checkpoint", amountMinor: 555, payers: [{ memberId: g.m.a, paidMinor: 555 }] }));
    let run = await svc.reconcileGroup(g.id);
    assert.equal(run.status, "clean", JSON.stringify(run.result.findings));
    assert.deepEqual(run.result.report.checkpoints, [{ sequence: at, ok: true }]);

    const checkpoints = col("split_ledger_checkpoints");
    await checkpoints.updateOne({ _id: checkpoint._id }, { $inc: { "balances.0.balanceMinor": 1 } });
    run = await svc.reconcileGroup(g.id);
    assert.deepEqual(failingCodes(run), ["R16"]);
    assert.deepEqual(run.result.report.checkpoints, [{ sequence: at, ok: false }]);
    await checkpoints.updateOne({ _id: checkpoint._id }, { $inc: { "balances.0.balanceMinor": -1 } });
    assert.equal((await svc.reconcileGroup(g.id)).status, "clean");

    // tamper with an entry BEFORE the checkpoint while keeping the totals: swap amounts between two members
    const early = (await entriesOf(g.id)).find((e) => e.sequence <= at && e.postings.length >= 2);
    const swapped = [{ ...early.postings[0], deltaMinor: early.postings[1].deltaMinor }, { ...early.postings[1], deltaMinor: early.postings[0].deltaMinor }, ...early.postings.slice(2)];
    await col("split_ledger_entries").updateOne({ _id: early._id }, { $set: { postings: swapped } });
    run = await svc.reconcileGroup(g.id);
    assert.ok(failingCodes(run).includes("R16"), failingCodes(run).join(","));

    // a raw checkpoint beyond ledgerSeq (and without a report)
    const g2 = await h.group("a", ["b", "c"]);
    await checkpoints.insertOne({ group: oid(g2.id), sequence: 5, entryCount: 5, balances: [], balancesHash: "0".repeat(64), reportId: new mongoose.Types.ObjectId(), reportHash: "0".repeat(64), createdAt: new Date() });
    assert.deepEqual(failingCodes(await svc.reconcileGroup(g2.id)), ["R16"]);
  });
});

/* ================================================================== */

describe("recording rules: locks, incidents, duplicates, stale and fenced results", () => {
  const drift = (g, member = "b", by = 100) => col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m[member]) }, { $inc: { "members.$.balanceMinor": by } });

  test("already locked: the incident is attached; reason, time, origin and reference never change (P7)", async () => {
    const g = await richGroup();
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1" });
    const original = (await rawGroup(g.id)).financialLock;
    await drift(g);
    const { recorded } = await reconcileAndRecord(g.id);
    assert.equal(recorded.outcome, "attached");
    assert.equal(recorded.publicRef, original.publicRef);
    const lock = (await rawGroup(g.id)).financialLock;
    for (const field of ["reason", "lockedAt", "lockedBy", "lockedByOperatorId", "incidentId", "publicRef"]) assert.deepEqual(lock[field], original[field], field);
    assert.equal(lock.relatedIncidents.length, 1);
    assert.equal(lock.relatedIncidents[0].incidentId, recorded.incidentId);
    assert.equal(lock.relatedIncidents[0].reason, "cache_drift");
    const report = await SplitReconciliationReport.findById(recorded.reportId).lean();
    assert.equal(report.publicRef, original.publicRef);
  });

  test("the same failure at the same sequence is recorded once (duplicate), a changed one again", async () => {
    const g = await richGroup();
    await drift(g);
    const first = await reconcileAndRecord(g.id);
    assert.equal(first.recorded.outcome, "locked");
    const second = await reconcileAndRecord(g.id);
    assert.equal(second.recorded.outcome, "duplicate");
    assert.equal(String(second.recorded.reportId), String(first.recorded.reportId));
    assert.equal(await SplitReconciliationReport.countDocuments({ group: oid(g.id) }), 1);
    await drift(g, "c", 5);
    const third = await reconcileAndRecord(g.id);
    assert.equal(third.recorded.outcome, "attached");
    assert.equal(await SplitReconciliationReport.countDocuments({ group: oid(g.id) }), 2);
    assert.equal((await rawGroup(g.id)).financialLock.incidentId, first.recorded.incidentId);
  });

  test("a clean run on a locked group is recorded but never unlocks (§7)", async () => {
    const g = await richGroup();
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1" });
    const { run, recorded } = await reconcileAndRecord(g.id);
    assert.equal(run.status, "clean");
    assert.equal(recorded.outcome, "clean");
    const stored = await rawGroup(g.id);
    assert.equal(stored.financialLock.state, "locked");
    assert.equal(stored.lastReconciled.reportHash, run.result.reportHash);
  });

  test("stale: a write after the snapshot → nothing recorded (no lock, no report, no lastReconciled)", async () => {
    for (const corrupt of [false, true]) {
      const g = await richGroup();
      if (corrupt) await drift(g);
      const run = await svc.reconcileGroup(g.id);
      assert.equal(run.status, corrupt ? "failed" : "clean");
      // a legitimate write lands before recording (cache drift doesn't stop a write here: the drift is on b, the write is a/c)
      await appendRaw(g.id, { kind: "correction", sourceType: "recovery", postings: [[g.m.a, 1], [g.m.c, -1]], edges: [[g.m.c, g.m.a, 1]] });
      const before = await rawGroup(g.id);
      const recorded = await svc.recordResult(run);
      assert.deepEqual(recorded, { recorded: false, outcome: "stale" });
      const after = await rawGroup(g.id);
      assert.equal(after.financialLock.state, "unlocked");
      assert.deepEqual(after.lastReconciled, before.lastReconciled);
      assert.equal(after.writeSeq, before.writeSeq);
      assert.equal(await SplitReconciliationReport.countDocuments({ group: oid(g.id) }), 0);
      assert.equal(await col("split_activities").countDocuments({ group: oid(g.id), action: "group_locked" }), 0);
    }
  });

  test("fence: a lost lease (fence false) or a failing fence records nothing", async () => {
    const g = await richGroup();
    await drift(g);
    const run = await svc.reconcileGroup(g.id);
    assert.deepEqual(await svc.recordResult(run, { fence: async () => false }), { recorded: false, outcome: "fenced_out" });
    await assert.rejects(svc.recordResult(run, { fence: async () => { throw new Error("lease store down"); } }), /lease store down/);
    const stored = await rawGroup(g.id);
    assert.equal(stored.financialLock.state, "unlocked");
    assert.equal(await SplitReconciliationReport.countDocuments({ group: oid(g.id) }), 0);
    // the fence runs inside the transaction (it receives the session)
    let seen = null;
    const recorded = await svc.recordResult(run, { fence: async (session) => { seen = session.inTransaction(); return true; }, worker: { owner: "host:1:abc", fence: 7 } });
    assert.equal(recorded.outcome, "locked");
    assert.equal(seen, true);
    assert.deepEqual((await SplitReconciliationReport.findById(recorded.reportId).lean()).worker, { owner: "host:1:abc", fence: 7 });
  });

  test("deleted and unknown groups are skipped; unrecordable runs are refused", async () => {
    const g = await h.group("a", ["b", "c"]);
    ok(await h.api().delete(`${base}/groups/${g.id}`).set(h.as("a")));
    assert.equal((await svc.reconcileGroup(g.id)).status, "skipped");
    assert.equal((await svc.reconcileGroup(new mongoose.Types.ObjectId())).status, "skipped");
    assert.deepEqual(await svc.recordResult({ status: "skipped" }), { recorded: false, outcome: "not_recordable" });
    assert.deepEqual(await svc.recordResult({ status: "unavailable" }), { recorded: false, outcome: "not_recordable" });
  });
});

/* ================================================================== */

describe("duplicate-report security review", () => {
  const drift = (g, member = "b", by = 100) => col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m[member]) }, { $inc: { "members.$.balanceMinor": by } });
  const reports = (g) => SplitReconciliationReport.find({ group: oid(g.id) }).sort({ createdAt: 1, _id: 1 }).lean();

  test("the same failure after the lock changed writeSeq is the same incident (hash differs, body otherwise equal)", async () => {
    const g = await richGroup();
    await drift(g);
    const first = await reconcileAndRecord(g.id);
    const afterLock = await rawGroup(g.id);
    assert.ok(afterLock.writeSeq > first.run.result.writeSeq, "the lock bumped writeSeq");
    const second = await reconcileAndRecord(g.id);
    assert.notEqual(second.run.result.reportHash, first.run.result.reportHash, "writeSeq is in the hashed body");
    assert.deepEqual({ ...second.run.result.report, writeSeq: 0 }, { ...first.run.result.report, writeSeq: 0 });
    assert.equal(second.recorded.outcome, "duplicate");
    assert.equal(second.recorded.publicRef, first.recorded.publicRef);
    assert.equal((await reports(g)).length, 1);
    const lock = (await rawGroup(g.id)).financialLock;
    assert.equal(lock.relatedIncidents.length, 0, "no extra incident");
    assert.equal(lock.incidentId, first.recorded.incidentId);
  });

  test("different failures at the same sequence are never duplicates: changed findings, changed records with the same findings", async () => {
    const g = await richGroup();
    await drift(g);
    const first = await reconcileAndRecord(g.id);
    const S = first.run.result.sequence;
    // 1. a changed finding (another member drifts)
    await drift(g, "c", -7);
    const second = await reconcileAndRecord(g.id);
    assert.equal(second.recorded.outcome, "attached");
    // 2. the same findings but a different record: tamper with an expense document's split input in a way
    //    that leaves every finding and vector unchanged (an item label) — the examined records differ
    await col("split_expenses").updateOne({ _id: oid(g.ex.itemized.id) }, { $set: { "splitInput.items.0.label": "Changed" } });
    const third = await reconcileAndRecord(g.id);
    assert.deepEqual(third.run.result.findings, second.run.result.findings);
    assert.deepEqual(third.run.result.report.vectors, second.run.result.report.vectors);
    assert.notEqual(third.run.result.report.inputs.expenses.hash, second.run.result.report.inputs.expenses.hash);
    assert.equal(third.recorded.outcome, "attached");
    // 3. a second, different tampering of the same document with the same finding text (R08 shares)
    const doc = await col("split_expenses").findOne({ _id: oid(g.ex.exact.id) });
    await col("split_expenses").updateOne({ _id: doc._id }, { $inc: { "shares.0.shareMinor": 1 } });
    const fourth = await reconcileAndRecord(g.id);
    await col("split_expenses").updateOne({ _id: doc._id }, { $inc: { "shares.0.shareMinor": 1 } });
    const fifth = await reconcileAndRecord(g.id);
    assert.deepEqual(fifth.run.result.findings, fourth.run.result.findings, "same findings");
    assert.equal(fifth.recorded.outcome, "attached", "but different data: a new incident");
    const stored = await reports(g);
    assert.equal(stored.length, 5);
    assert.ok(stored.every((r) => r.sequence === S));
    assert.equal(new Set(stored.map((r) => r.incidentId)).size, 5);
    const lock = (await rawGroup(g.id)).financialLock;
    assert.equal(lock.incidentId, first.recorded.incidentId, "original incident kept");
    assert.equal(lock.relatedIncidents.length, 4);
  });

  test("an identical failure in another group is never the same report", async () => {
    const one = await h.group("a", ["b", "c"]);
    const two = await h.group("a", ["b", "c"]);
    for (const g of [one, two]) await drift(g, "b", 3);
    const r1 = await reconcileAndRecord(one.id);
    const r2 = await reconcileAndRecord(two.id);
    assert.equal(r1.recorded.outcome, "locked");
    assert.equal(r2.recorded.outcome, "locked");
    assert.notEqual(r1.run.result.reportHash, r2.run.result.reportHash);
    assert.notEqual(r1.recorded.publicRef, r2.recorded.publicRef);
    assert.equal(await SplitReconciliationReport.countDocuments({ group: oid(one.id) }), 1);
    assert.equal(await SplitReconciliationReport.countDocuments({ group: oid(two.id) }), 1);
  });

  test("a group that is no longer locked is never deduplicated: the failure locks it again", async () => {
    const g = await richGroup();
    await drift(g);
    const first = await reconcileAndRecord(g.id);
    const lockedState = await rawGroup(g.id);
    // simulated unlock (the real one is Step 4.6) that bumps writeSeq: a new report and a new incident
    await col("split_groups").updateOne({ _id: oid(g.id) }, { $set: { "financialLock.state": "unlocked" }, $inc: { writeSeq: 1 } });
    const second = await reconcileAndRecord(g.id);
    assert.equal(second.recorded.outcome, "locked");
    assert.notEqual(second.recorded.incidentId, first.recorded.incidentId);
    assert.equal((await reports(g)).length, 2);
    // an unlock that left writeSeq where the first report saw it: identical hash → locked again, the stored report is reused
    await col("split_groups").updateOne({ _id: oid(g.id) }, { $set: { "financialLock.state": "unlocked", writeSeq: first.run.result.writeSeq } });
    const third = await reconcileAndRecord(g.id);
    assert.equal(third.run.result.reportHash, first.run.result.reportHash);
    assert.equal(third.recorded.outcome, "locked");
    assert.equal(String(third.recorded.reportId), String(first.recorded.reportId));
    assert.equal((await reports(g)).length, 2);
    assert.equal((await rawGroup(g.id)).financialLock.state, "locked");
    assert.ok(lockedState.writeSeq > first.run.result.writeSeq);
  });
});

/* ================================================================== */

describe("verification metadata (lastReconciled, lastReconciledSeq, lastReconciledAt)", () => {
  const drift = (g) => col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.b) }, { $inc: { "members.$.balanceMinor": 1 } });
  const meta = async (g) => {
    const x = await rawGroup(g.id);
    return { lastReconciled: x.lastReconciled, lastReconciledSeq: x.lastReconciledSeq, lastReconciledAt: x.lastReconciledAt };
  };
  /** A group verified clean once, so every later outcome is compared with real metadata. */
  const verified = async () => {
    const g = await richGroup();
    const { recorded } = await reconcileAndRecord(g.id);
    assert.equal(recorded.outcome, "clean");
    const m = await meta(g);
    assert.equal(m.lastReconciledSeq, (await rawGroup(g.id)).ledgerSeq);
    return { g, m };
  };

  test("only a clean run advances it; a clean run never unlocks", async () => {
    const { g, m } = await verified();
    assert.equal(m.lastReconciled.sequence, m.lastReconciledSeq);
    assert.deepEqual(m.lastReconciled.at, m.lastReconciledAt);
    await h.created("a", g.id, h.expenseBody(g.m));
    const { recorded } = await reconcileAndRecord(g.id);
    assert.equal(recorded.outcome, "clean");
    assert.equal((await meta(g)).lastReconciledSeq, m.lastReconciledSeq + 1);
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:ops-1" });
    await reconcileAndRecord(g.id);
    assert.equal((await rawGroup(g.id)).financialLock.state, "locked");
    assert.equal(ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("b"))).data.reconciliation.state, "under_review");
  });

  test("failed (new lock), failed (attached), duplicate: unchanged", async () => {
    const { g, m } = await verified();
    await drift(g);
    assert.equal((await reconcileAndRecord(g.id)).recorded.outcome, "locked");
    assert.deepEqual(await meta(g), m);
    assert.equal((await reconcileAndRecord(g.id)).recorded.outcome, "duplicate");
    assert.deepEqual(await meta(g), m);
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.c) }, { $inc: { "members.$.balanceMinor": 1 } });
    assert.equal((await reconcileAndRecord(g.id)).recorded.outcome, "attached");
    assert.deepEqual(await meta(g), m);
  });

  test("unavailable, stale, fenced out, busy: unchanged (clean and failed results alike)", async () => {
    for (const corruptIt of [false, true]) {
      const { g, m } = await verified();
      if (corruptIt) await drift(g);
      // unavailable
      const unavailable = await svc.reconcileGroup(g.id, { maxDurationMs: -1 });
      assert.deepEqual(await svc.recordResult(unavailable), { recorded: false, outcome: "not_recordable" });
      // fenced out
      const run = await svc.reconcileGroup(g.id);
      assert.equal(run.status, corruptIt ? "failed" : "clean");
      assert.equal((await svc.recordResult(run, { fence: async () => false })).outcome, "fenced_out");
      assert.deepEqual(await meta(g), m);
      // busy: the transaction keeps hitting transient conflicts until its deadline
      let calls = 0;
      const busyFence = async () => {
        calls += 1;
        if (calls === 1) await new Promise((r) => setTimeout(r, 5100));
        const error = new mongoose.mongo.MongoServerError({ message: "simulated write conflict", code: 112 });
        error.addErrorLabel("TransientTransactionError");
        throw error;
      };
      assert.deepEqual(await svc.recordResult(run, { fence: busyFence }), { recorded: false, outcome: "busy" });
      assert.equal(calls, 1, "the retry after the deadline gives up before running anything");
      assert.deepEqual(await meta(g), m);
      assert.equal((await rawGroup(g.id)).financialLock.state, "unlocked");
      // stale
      await appendRaw(g.id, { kind: "correction", sourceType: "recovery", postings: [[g.m.a, 1], [g.m.c, -1]], edges: [[g.m.c, g.m.a, 1]] });
      assert.equal((await svc.recordResult(run)).outcome, "stale");
      assert.deepEqual(await meta(g), m);
      assert.equal((await rawGroup(g.id)).financialLock.state, "unlocked");
      assert.equal(await SplitReconciliationReport.countDocuments({ group: oid(g.id) }), 0);
    }
  });

  test("the balances endpoint never reports an unsuccessful run as verified", async () => {
    const { g } = await verified();
    await h.created("a", g.id, h.expenseBody(g.m, { description: "After verification", amountMinor: 4321, payers: [{ memberId: g.m.a, paidMinor: 4321 }] })); // S moves past the verified sequence
    const state = async () => ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("b"))).data.reconciliation.state;
    assert.equal(await state(), "checking");
    await svc.recordResult(await svc.reconcileGroup(g.id, { maxDurationMs: -1 })); // unavailable
    assert.equal(await state(), "checking");
    const stale = await svc.reconcileGroup(g.id);
    await h.created("a", g.id, h.expenseBody(g.m, { description: "Makes it stale", amountMinor: 1234, payers: [{ memberId: g.m.a, paidMinor: 1234 }] }));
    await svc.recordResult(stale);
    assert.equal(await state(), "checking");
    await drift(g);
    await reconcileAndRecord(g.id); // failed → locked
    assert.equal(await state(), "under_review");
  });
});

/* ================================================================== */

describe("lock and redaction after a reconciliation lock (Step 4.2 still in force)", () => {
  test("receipts 423, split preview 423, no figures, no internal ids or reasons anywhere members can read", async () => {
    const g = await richGroup();
    const img = require("./helpers/images");
    await img.prepare();
    const uploaded = ok(
      await h.api().post(`${base}/groups/${g.id}/expenses/${g.ex.itemized.id}/receipts`).set(h.as("a")).set("Idempotency-Key", newKey()).attach("file", img.jpeg(), { contentType: "image/jpeg", filename: "r.jpg" }),
      201
    ).data.expense;
    const fileId = uploaded.receipts[0].id;
    const before = await h.api().get(`${base}/groups/${g.id}/expenses/${g.ex.itemized.id}/receipts/${fileId}`).set(h.as("b"));
    assert.equal(before.status, 200, JSON.stringify(before.body && before.body.code) + JSON.stringify(uploaded.receipts));
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.b) }, { $inc: { "members.$.balanceMinor": 50 } });
    const { recorded } = await reconcileAndRecord(g.id);
    assert.equal(recorded.outcome, "locked");

    const download = await h.api().get(`${base}/groups/${g.id}/expenses/${g.ex.itemized.id}/receipts/${fileId}`).set(h.as("b"));
    assert.equal(download.status, 423);
    assert.equal(download.body.code, "GROUP_LOCKED");
    const preview = await h.api().post(`${base}/preview`).set(h.as("a")).send({ groupId: g.id, amountMinor: 100, currency: "INR", payers: [{ memberId: g.m.a, paidMinor: 100 }], splitMethod: "equal", splitInput: { participants: [g.m.a, g.m.b] } });
    assert.equal(preview.status, 423);
    const write = await h.create("a", g.id, h.expenseBody(g.m));
    assert.equal(write.status, 423);

    const bodies = [
      download.body,
      preview.body,
      write.body,
      ok(await h.api().get(`${base}/groups/${g.id}`).set(h.as("b"))),
      ok(await h.api().get(`${base}/groups`).set(h.as("b"))),
      ok(await h.api().get(`${base}/groups/${g.id}/expenses/${g.ex.itemized.id}`).set(h.as("a"))),
      ok(await h.api().get(`${base}/groups/${g.id}/expenses`).set(h.as("c"))),
      ok(await h.api().get(`${base}/groups/${g.id}/balances`).set(h.as("e"))),
    ];
    // activity has no route yet (Phase 6): the stored records carry the public reference only
    bodies.push(await col("split_activities").find({ group: oid(g.id) }).toArray());
    const lock = (await rawGroup(g.id)).financialLock;
    for (const body of bodies) {
      const text = JSON.stringify(body);
      assert.doesNotMatch(text, /INC-\d{8}/);
      assert.equal(text.includes(lock.incidentId), false);
      assert.doesNotMatch(text, /reconciliation_failed|cache_drift|"R(0\d|1[0-6])"|reportHash|op:/);
    }
    const detail = bodies[5].data;
    assert.equal(detail.financialsHidden, true);
    assert.equal(detail.amountMinor, null);
    assert.ok(JSON.stringify(bodies.slice(3)).includes(recorded.publicRef), "the public reference is shown");
  });
});

/* ================================================================== */

describe("reports are append-only with the approved uniqueness", () => {
  test("no update or delete through the model; duplicate (group, sequence, purpose, hash) refused; other purposes allowed", async () => {
    const g = await richGroup();
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.b) }, { $inc: { "members.$.balanceMinor": 3 } });
    const { recorded, run } = await reconcileAndRecord(g.id);
    const id = recorded.reportId;
    await assert.rejects(SplitReconciliationReport.updateOne({ _id: id }, { $set: { report: "{}" } }));
    await assert.rejects(SplitReconciliationReport.findOneAndUpdate({ _id: id }, { $set: { purpose: "checkpoint" } }));
    await assert.rejects(SplitReconciliationReport.deleteOne({ _id: id }));
    await assert.rejects(SplitReconciliationReport.findOneAndDelete({ _id: id }));
    const doc = await SplitReconciliationReport.findById(id);
    doc.report = "{}";
    await assert.rejects(doc.save());
    const base = { group: oid(g.id), sequence: run.result.sequence, writeSeq: run.result.writeSeq, reportHash: run.result.reportHash, report: run.result.reportText };
    await assert.rejects(SplitReconciliationReport.create({ ...base, purpose: "failure" }), (e) => e.code === 11000);
    await assert.rejects(SplitReconciliationReport.create({ ...base, purpose: "pre_unlock" }), /only failed reports/);
    await assert.rejects(SplitReconciliationReport.create({ ...base, purpose: "other" }));
    // clean reports may be stored as checkpoint / pre_unlock (Steps 4.4 / 4.6), once per purpose
    const clean = (await svc.reconcileGroup((await richGroup()).id)).result;
    const cleanBase = { group: oid(clean.report.group), sequence: clean.sequence, writeSeq: clean.writeSeq, reportHash: clean.reportHash, report: clean.reportText };
    await SplitReconciliationReport.create({ ...cleanBase, purpose: "pre_unlock" });
    await SplitReconciliationReport.create({ ...cleanBase, purpose: "checkpoint" });
    await assert.rejects(SplitReconciliationReport.create({ ...cleanBase, purpose: "checkpoint" }), (e) => e.code === 11000);
    await assert.rejects(SplitReconciliationReport.create({ ...cleanBase, purpose: "failure" }), /only failed reports/);
    // integrity: hash, canonical text, binding to group / sequence / writeSeq
    const integrity = [
      [{ reportHash: "not-a-hash" }, /reportHash/],
      [{ reportHash: run.result.reportHash.replace(/^./, (c) => (c === "0" ? "1" : "0")) }, /doesn't match/],
      [{ report: run.result.reportText.replace('"result":"failed"', '"result":"failed" ') }, /canonical/],
      [{ report: JSON.stringify(JSON.parse(run.result.reportText), null, 1) }, /canonical/],
      [{ group: oid(clean.report.group) }, /another group/],
      [{ sequence: run.result.sequence + 1 }, /another group, sequence/],
      [{ writeSeq: run.result.writeSeq + 1 }, /writeSeq/],
    ];
    for (const [change, message] of integrity) {
      await assert.rejects(SplitReconciliationReport.create({ ...base, purpose: "failure", sequence: base.sequence, ...change, reportHash: change.reportHash || base.reportHash }), message, JSON.stringify(Object.keys(change)));
    }
  });
});

/* ================================================================== */

describe("snapshot consistency and fail-closed behaviour", () => {
  test("probe: snapshot reads are available on the replica set", async () => {
    assert.deepEqual(await svc.probeSnapshot(), { ok: true });
  });

  test("writes committed during the run are invisible: no false positive, result as of the snapshot", async () => {
    const g = await richGroup();
    const before = await rawGroup(g.id);
    const run = await svc.reconcileGroup(g.id, {
      hooks: {
        afterGroupRead: async () => {
          await h.created("b", g.id, h.expenseBody(g.m, { description: "During run", amountMinor: 777, payers: [{ memberId: g.m.b, paidMinor: 777 }], splitInput: { participants: [g.m.b, g.m.c] } }));
        },
      },
    });
    assert.equal(run.status, "clean", JSON.stringify(run.result.findings));
    assert.equal(run.result.sequence, before.ledgerSeq);
    assert.equal(run.result.report.entryCount, before.ledgerSeq);
    // and its result is stale now
    assert.equal((await svc.recordResult(run)).outcome, "stale");
    // writes while the entries stream in (edit + delete) are invisible too
    let fired = false;
    const run2 = await svc.reconcileGroup(g.id, {
      hooks: {
        onEntry: async () => {
          if (fired) return;
          fired = true;
          const current = ok(await h.api().get(`${base}/groups/${g.id}/expenses/${g.ex.exact.id}`).set(h.as("a"))).data;
          ok(await h.edit("a", g.id, current.id, h.editable(current, { notes: "edited mid-run" })));
          ok(await h.del("a", g.id, g.ex.itemized.id, 1));
        },
      },
    });
    assert.equal(run2.status, "clean", JSON.stringify(run2.result.findings));
    assert.equal((await svc.reconcileGroup(g.id)).status, "clean");
  });

  test("fail closed: time budget exceeded, snapshot too old, read errors, core errors → unavailable, nothing recorded", async () => {
    const g = await richGroup();
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.b) }, { $inc: { "members.$.balanceMinor": 9 } });
    let slow = 0;
    const failures = [
      [{ maxDurationMs: -1 }, "time_budget_exceeded"],
      // the budget runs out part-way through the ledger: no partial result
      [{ maxDurationMs: 200, hooks: { onEntry: async () => { slow += 1; if (slow === 3) await new Promise((r) => setTimeout(r, 300)); } } }, "time_budget_exceeded"],
      [{ hooks: { onEntry: async () => { const e = new Error("Read timestamp is older than the oldest available timestamp"); e.code = 239; throw e; } } }, "snapshot_too_old"],
      [{ hooks: { onEntry: async () => { const e = new Error("snapshot unavailable"); e.code = 246; throw e; } } }, "snapshot_too_old"],
      [{ hooks: { afterGroupRead: async () => { throw new Error("connection reset"); } } }, "read_failed"],
      [{ hooks: { onEntry: async (entry) => Object.defineProperty(entry, "postings", { get() { throw new Error("boom"); } }) } }, "core_error"],
    ];
    for (const [options, reason] of failures) {
      const run = await svc.reconcileGroup(g.id, options);
      assert.deepEqual({ status: run.status, reason: run.reason }, { status: "unavailable", reason });
      assert.equal(run.result, undefined, "no partial result");
      assert.deepEqual(await svc.recordResult(run), { recorded: false, outcome: "not_recordable" });
    }
    const stored = await rawGroup(g.id);
    assert.equal(stored.financialLock.state, "unlocked");
    assert.equal(stored.lastReconciled.sequence, null);
    assert.equal(await SplitReconciliationReport.countDocuments({ group: oid(g.id) }), 0);
    // the corruption is still found by a normal run
    assert.equal((await svc.reconcileGroup(g.id)).status, "failed");
  });
});

/* ================================================================== */

describe("concurrency", () => {
  test("parallel expense writes while runs are recorded: never a false failure, no lock, final run clean", async () => {
    const g = await h.group("a", ["b", "c", "d"]);
    const writes = Array.from({ length: 12 }, (_, i) =>
      h.createRetrying(["a", "b", "c"][i % 3], g.id, h.expenseBody(g.m, { description: `Load ${i}`, amountMinor: 1000 + i, payers: [{ memberId: g.m.a, paidMinor: 1000 + i }], splitInput: { participants: [g.m.a, g.m.b, g.m.c, g.m.d] } }))
    );
    const runs = Array.from({ length: 6 }, async () => {
      const outcomes = [];
      for (let i = 0; i < 3; i += 1) {
        const run = await svc.reconcileGroup(g.id);
        assert.notEqual(run.status, "failed", JSON.stringify(run.result && run.result.findings));
        assert.equal(run.status, "clean");
        outcomes.push((await svc.recordResult(run)).outcome);
      }
      return outcomes;
    });
    const [writeResults, runOutcomes] = await Promise.all([Promise.all(writes), Promise.all(runs)]);
    for (const res of writeResults) assert.equal(res.status, 201, JSON.stringify(res.body));
    for (const outcome of runOutcomes.flat()) assert.ok(["clean", "stale", "busy"].includes(outcome), outcome);
    const stored = await rawGroup(g.id);
    assert.equal(stored.financialLock.state, "unlocked");
    const final = await reconcileAndRecord(g.id);
    assert.equal(final.run.status, "clean");
    assert.equal(final.recorded.outcome, "clean");
    assert.equal((await rawGroup(g.id)).lastReconciled.sequence, 12);
    await oracle(g.id);
  });

  test("two runs recording the same failure concurrently: one lock, one report", async () => {
    const g = await richGroup();
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.c) }, { $inc: { "members.$.balanceMinor": 4 } });
    const [r1, r2] = await Promise.all([svc.reconcileGroup(g.id), svc.reconcileGroup(g.id)]);
    const outcomes = (await Promise.all([svc.recordResult(r1), svc.recordResult(r2)])).map((r) => r.outcome).sort();
    assert.deepEqual(outcomes, ["duplicate", "locked"]);
    assert.equal(await SplitReconciliationReport.countDocuments({ group: oid(g.id) }), 1);
    assert.equal(await col("split_activities").countDocuments({ group: oid(g.id), action: "group_locked" }), 1);
  });

  test("a reconciliation lock racing expense writes: each write is 201 or 423, nothing partial", async () => {
    const g = await richGroup();
    // offsetting drift: Σ cache stays 0, so the write path's own check doesn't fire
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.e) }, { $inc: { "members.$.balanceMinor": 2 } });
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.c) }, { $inc: { "members.$.balanceMinor": -2 } });
    const run = await svc.reconcileGroup(g.id);
    const writes = Array.from({ length: 6 }, (_, i) =>
      h.createRetrying("a", g.id, h.expenseBody(g.m, { description: `Race ${i}`, amountMinor: 500 + i, payers: [{ memberId: g.m.a, paidMinor: 500 + i }], splitInput: { participants: [g.m.a, g.m.b] } }))
    );
    const [recorded, ...results] = await Promise.all([svc.recordResult(run), ...writes]);
    const committed = results.filter((r) => r.status === 201).length;
    for (const r of results) assert.ok([201, 423].includes(r.status), `${r.status} ${JSON.stringify(r.body)}`);
    if (committed > 0) assert.equal(recorded.outcome, "stale", "a write after the snapshot makes the result stale");
    const stored = await rawGroup(g.id);
    assert.equal(stored.expenseCount, 6 + committed); // rich group: 7 created, 1 deleted
    if (recorded.outcome === "stale") {
      // the drift is still there: the next run finds and records it
      const again = await reconcileAndRecord(g.id);
      assert.equal(again.run.result.lockReason, "cache_drift");
      assert.equal(again.recorded.outcome, "locked");
    } else {
      assert.equal(stored.financialLock.state, "locked");
    }
  });
});

/* ================================================================== */

describe("operator script (read-only)", () => {
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const os = require("node:os");
  const script = path.join(__dirname, "..", "..", "scripts", "split-reconcile.js");
  // cwd outside the project: dotenv finds no .env, so only the test database is used
  const cli = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: os.tmpdir(), env: { PATH: process.env.PATH, MONGO_URI: h.uri, SystemRoot: process.env.SystemRoot }, encoding: "utf8", timeout: 60000 });

  test("--probe, --group clean / failed (exit codes), usage errors; never writes", async () => {
    assert.equal(cli("--probe").status, 0);
    const g = await richGroup();
    const clean = cli("--group", g.id);
    assert.equal(clean.status, 0, clean.stderr);
    assert.match(clean.stdout, /status=clean/);
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.b) }, { $inc: { "members.$.balanceMinor": 1 } });
    const before = await rawGroup(g.id);
    const failed = cli("--group", g.id);
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stdout, /failing=R13 .*would_lock=cache_drift/);
    assert.doesNotMatch(failed.stdout, /Asha|Bala|example\.test/);
    const json = cli("--group", g.id, "--json");
    const parsed = JSON.parse(json.stdout);
    assert.equal(parsed.status, "failed");
    assert.equal(parsed.report.result, "failed");
    assert.match(parsed.reportHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(JSON.parse(cli("--probe", "--json").stdout), { snapshot: "available" });
    const missing = cli("--group", "0".repeat(24), "--json");
    assert.equal(missing.status, 0);
    assert.deepEqual(JSON.parse(missing.stdout), { status: "skipped", reason: "not_found" });
    for (const r of [clean, failed, json]) assert.doesNotMatch(r.stdout + r.stderr, /Asha|Bala|example\.test|Pizza|Itemized/);
    const after = await rawGroup(g.id);
    assert.deepEqual(after.financialLock, before.financialLock, "read-only: nothing locked");
    assert.equal(after.writeSeq, before.writeSeq);
    assert.equal(await SplitReconciliationReport.countDocuments({ group: oid(g.id) }), 0);
    for (const bad of [[], ["--group"], ["--group", "nope"], ["--probe", "--group", g.id]]) assert.equal(cli(...bad).status, 2, bad.join(" "));
  });
});

describe("recordResult input checks", () => {
  test("incomplete, mismatched or forged run objects are never recorded", async () => {
    const g = await richGroup();
    await col("split_groups").updateOne({ _id: oid(g.id), "members._id": oid(g.m.b) }, { $inc: { "members.$.balanceMinor": 1 } });
    const run = await svc.reconcileGroup(g.id);
    const other = await h.group("a", ["b"]);
    const forged = [
      { ...run, result: undefined },
      { ...run, groupId: other.id }, // result of another group
      { ...run, status: "clean" }, // a failed result presented as clean
      { ...run, result: { ...run.result, sequence: 1.5 } },
      { ...run, result: { ...run.result, lockReason: null } },
    ];
    for (const bad of forged) assert.deepEqual(await svc.recordResult(bad), { recorded: false, outcome: "not_recordable" });
    for (const id of [g.id, other.id]) {
      const stored = await rawGroup(id);
      assert.equal(stored.financialLock.state, "unlocked");
      assert.equal(stored.lastReconciled.sequence, null);
    }
    assert.equal(await SplitReconciliationReport.countDocuments({ group: { $in: [oid(g.id), oid(other.id)] } }), 0);
  });
});
