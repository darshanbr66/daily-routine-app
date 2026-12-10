/**
 * Step 4.3 — the pure reconciliation core and canonical JSON, without a
 * database. Every check R01–R16 is triggered on its own (including
 * corruption a unique index makes impossible in MongoDB: duplicate
 * sequences, an entry id twice), plus checkpoint validation, lock-reason
 * classification, finding caps, unsafe sums, input binding and
 * determinism.
 */
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const engine = require("../../src/services/split/engine");
const { reconcileModel, createReconciler, MAX_FINDINGS_PER_CODE, SEVERITY, fingerprint } = require("../../src/services/split/reconciliationCore");
const { canonicalize, domainHash, hashValue, createDigest, CONTEXTS } = require("../../src/services/split/canonical");
const checkpointRules = require("../../src/services/split/checkpoint");

const hex = (n) => n.toString(16).padStart(24, "0");
const A = hex(0xa1);
const B = hex(0xb2);
const C = hex(0xc3);
const G = hex(0x99);
let nextId = 0x1000;
const id = () => hex((nextId += 1));

/** An expense document + its ledger entry, built with the engine like the service does. */
const expense = ({ amountMinor, payers, participants, sequence, version = 1 }) => {
  const eid = id();
  const computed = engine.computeExpense({ amountMinor, currency: "INR", payers, splitMethod: "equal", splitInput: { participants } });
  const built = engine.entryFromNets(computed.nets);
  const entry = {
    _id: id(),
    group: G,
    sequence,
    kind: "expense",
    source: { type: "expense", id: eid, version },
    reverses: null,
    postings: built.postings.map((p) => ({ member: p.memberId, deltaMinor: p.deltaMinor })),
    edges: built.edges.map((e) => ({ from: e.from, to: e.to, amountMinor: e.amountMinor })),
    currency: "INR",
  };
  const doc = {
    _id: eid,
    group: G,
    status: "active",
    version,
    currency: "INR",
    amountMinor,
    payers: computed.payers.map((p) => ({ member: p.memberId, paidMinor: p.paidMinor })),
    shares: computed.shares.filter((s) => s.shareMinor > 0).map((s) => ({ member: s.memberId, shareMinor: s.shareMinor })),
    splitMethod: "equal",
    splitInput: { participants },
    currentLedgerEntry: entry._id,
  };
  return { doc, entry };
};

const reversalOf = (entry, sequence) => ({
  _id: id(),
  group: G,
  sequence,
  kind: "expense_reversal",
  source: { ...entry.source },
  reverses: entry._id,
  postings: entry.postings.map((p) => ({ member: p.member, deltaMinor: -p.deltaMinor })),
  edges: entry.edges.map((e) => ({ from: e.to, to: e.from, amountMinor: e.amountMinor })),
  currency: "INR",
});

/** A clean two-expense model; returns pieces to corrupt. */
const model = () => {
  const one = expense({ amountMinor: 900, payers: [{ memberId: A, paidMinor: 900 }], participants: [A, B, C], sequence: 1 });
  const two = expense({ amountMinor: 600, payers: [{ memberId: B, paidMinor: 600 }], participants: [B, C], sequence: 2 });
  const L = new Map();
  for (const e of [one.entry, two.entry]) for (const p of e.postings) L.set(p.member, (L.get(p.member) || 0) + p.deltaMinor);
  const group = {
    _id: G,
    ledgerSeq: 2,
    writeSeq: 9,
    currency: "INR",
    expenseCount: 2,
    members: [A, B, C].map((m) => ({ _id: m, status: "active", balanceMinor: L.get(m) || 0 })),
  };
  return { group, entries: [one.entry, two.entry], expenses: [one.doc, two.doc], one, two };
};
const failing = (result) => [...new Set(result.findings.filter((f) => f.severity !== "warning").map((f) => f.code))].sort();

const clone = (value) => structuredClone(value);
/** Reconcile a corrupted copy of the clean model. */
const corrupt = (fn) => {
  const m = clone(model());
  fn(m);
  return reconcileModel(m);
};
const hasFinding = (result, code, detail) => result.findings.some((f) => f.code === code && (!detail || detail.test(f.detail)));
const membersWith = (group, deltas) => ({ ...group, members: group.members.map((x) => ({ ...x, balanceMinor: x.balanceMinor + (deltas[x._id] || 0) })) });
/** A balanced correction listed by its recovery action (source.id = action id). */
const listedCorrection = (sequence, postings, edges, groupId = G) => {
  const actionId = id();
  const entry = { _id: id(), group: G, sequence, kind: "correction", source: { type: "recovery", id: actionId, version: 1 }, reverses: null, postings, edges, currency: "INR" };
  return { entry, action: { _id: actionId, group: groupId, ledgerEntryIds: [entry._id] } };
};

describe("pure core: clean data", () => {
  test("a clean model is clean and L = K = E = D", () => {
    const r = reconcileModel(model());
    assert.equal(r.clean, true, JSON.stringify(r.findings));
    assert.equal(r.lockReason, null);
    const { L, K, D, E } = r.report.vectors;
    assert.deepEqual(K, L);
    assert.deepEqual(E, L);
    assert.deepEqual(D, L);
    assert.deepEqual(L.map((x) => x.minor), [600, 0, -600]); // A +600, B 0, C −600
    assert.equal(r.report.result, "clean");
    assert.equal(r.report.entryCount, 2);
  });

  test("a clean delete (reversal) and an empty group are clean", () => {
    const m = model();
    const rev = reversalOf(m.one.entry, 3);
    const deleted = { ...m.one.doc, status: "deleted", version: 2, currentLedgerEntry: null };
    const group = { ...m.group, ledgerSeq: 3, expenseCount: 1, members: m.group.members.map((x) => ({ ...x, balanceMinor: x._id === A ? 0 : x._id === B ? 300 : -300 })) };
    const r = reconcileModel({ group, entries: [...m.entries, rev], expenses: [deleted, m.two.doc] });
    assert.equal(r.clean, true, JSON.stringify(r.findings));
    const empty = reconcileModel({ group: { _id: G, ledgerSeq: 0, writeSeq: 0, currency: "INR", expenseCount: 0, members: [{ _id: A, status: "active", balanceMinor: 0 }] } });
    assert.equal(empty.clean, true, JSON.stringify(empty.findings));
  });

  test("severities: R13 cache_drift, R15 warning, everything else critical", () => {
    for (let n = 1; n <= 16; n += 1) {
      const code = `R${String(n).padStart(2, "0")}`;
      assert.equal(SEVERITY[code], code === "R13" ? "cache_drift" : code === "R15" ? "warning" : "critical", code);
    }
  });
});

describe("pure core: every check fires", () => {
  test("R01 sequences: gap, duplicate, id twice, beyond ledgerSeq, unordered, not an integer, ledgerSeq not safe", () => {
    assert.ok(hasFinding(corrupt((m) => m.entries.shift()), "R01", /missing/));
    assert.ok(hasFinding(corrupt((m) => (m.entries[1].sequence = 1)), "R01", /duplicate sequence/));
    assert.ok(hasFinding(corrupt((m) => m.entries.push(clone(m.entries[0]))), "R01", /appears twice/));
    assert.ok(hasFinding(corrupt((m) => (m.group.ledgerSeq = 1)), "R01", /beyond ledgerSeq/));
    assert.ok(hasFinding(corrupt((m) => (m.entries[0].sequence = 1.5)), "R01", /not an integer/));
    assert.ok(hasFinding(corrupt((m) => (m.group.ledgerSeq = "2")), "R01", /ledgerSeq/));
    const m = model();
    const reconciler = createReconciler(m);
    reconciler.addEntry(m.entries[1]);
    reconciler.addEntry(m.entries[0]);
    assert.ok(hasFinding(reconciler.finish(), "R01", /sequence order/));
  });

  test("R02 shape: non-member, member twice, zero/unsafe posting, kind, currency, source, group, members", () => {
    const stranger = hex(0xdead);
    const cases = [
      [(m) => (m.entries[0].postings[0].member = stranger), /non-member/],
      [(m) => m.entries[0].postings.push({ ...m.entries[0].postings[0], deltaMinor: 0 + 1 }, { ...m.entries[0].postings[1], deltaMinor: -1 }), /twice/],
      [(m) => m.entries[0].postings.push({ member: B, deltaMinor: 0 }), /non-zero safe integer/],
      [(m) => (m.entries[0].postings[0].deltaMinor = 2 ** 60), /non-zero safe integer/],
      [(m) => (m.entries[0].postings[0].deltaMinor = "600"), /non-zero safe integer/],
      [(m) => (m.entries[0].kind = "magic"), /unknown kind/],
      [(m) => (m.entries[0].currency = "USD"), /currency/],
      [(m) => (m.entries[0].source.version = 0), /malformed source/],
      [(m) => (m.entries[0].reverses = m.entries[1]._id), /no reverses/],
      [(m) => (m.entries[0].source.type = "recovery"), /expense source/],
      [(m) => (m.entries[0].group = hex(0x77)), /another group/],
      [(m) => delete m.entries[0].postings, /postings missing/],
      [(m) => (m.entries[0].edges[0].to = stranger), /edge to a non-member/],
      [(m) => m.group.members.push(clone(m.group.members[0])), /listed twice/],
      [(m) => (m.expenses[0].status = "archived"), /unknown expense status/],
    ];
    for (const [fn, detail] of cases) assert.ok(hasFinding(corrupt(fn), "R02", detail), String(detail));
  });

  test("R03 / R11: an entry that doesn't sum to zero", () => {
    const r = corrupt((m) => (m.entries[0].postings[0].deltaMinor += 1));
    assert.ok(hasFinding(r, "R03"));
    assert.ok(hasFinding(r, "R11"));
    assert.equal(r.lockReason, "reconciliation_failed");
  });

  test("R04 / R12: malformed, non-positive and inconsistent edges", () => {
    assert.ok(hasFinding(corrupt((m) => (m.entries[0].edges[0].to = m.entries[0].edges[0].from)), "R04", /malformed edge/));
    assert.ok(hasFinding(corrupt((m) => (m.entries[0].edges[0].amountMinor = -5)), "R04", /positive safe integer/));
    const r = corrupt((m) => (m.entries[0].edges[0].amountMinor += 1));
    assert.ok(hasFinding(r, "R04", /reproduce/));
    assert.ok(hasFinding(r, "R12"));
    // swapped edge direction: per-entry flows differ
    assert.ok(hasFinding(corrupt((m) => Object.assign(m.entries[1].edges[0], { from: m.entries[1].edges[0].to, to: m.entries[1].edges[0].from })), "R04"));
  });

  test("R05 reversals: of a reversal, twice, target missing/later, not an exact negation, other source, of a correction", () => {
    const m = model();
    const rev = reversalOf(m.one.entry, 3);
    const deleted = { ...m.one.doc, status: "deleted", version: 2, currentLedgerEntry: null };
    const groupAfter = { ...m.group, ledgerSeq: 3, expenseCount: 1, members: m.group.members.map((x) => ({ ...x, balanceMinor: x._id === A ? 0 : x._id === B ? 300 : -300 })) };
    const base = { group: groupAfter, expenses: [deleted, m.two.doc] };
    const with4 = { ...base, group: { ...groupAfter, ledgerSeq: 4 } };

    assert.ok(hasFinding(reconcileModel({ ...with4, entries: [...m.entries, rev, reversalOf(rev, 4)] }), "R05", /reversal of a reversal/));
    assert.ok(hasFinding(reconcileModel({ ...with4, entries: [...m.entries, rev, { ...rev, _id: id(), sequence: 4 }] }), "R05", /more than once/));
    assert.ok(hasFinding(reconcileModel({ ...base, entries: [...m.entries, { ...rev, reverses: id() }] }), "R05", /missing or later/));
    const early = { ...reversalOf(m.two.entry, 1), _id: id() };
    assert.ok(hasFinding(reconcileModel({ ...m, group: { ...m.group, ledgerSeq: 3 }, entries: [early, { ...m.one.entry, sequence: 2 }, { ...m.two.entry, sequence: 3 }] }), "R05", /missing or later/));
    const skewed = { ...rev, postings: rev.postings.map((p, i) => ({ ...p, deltaMinor: p.deltaMinor + (i === 0 ? 1 : i === 1 ? -1 : 0) })) };
    assert.ok(hasFinding(reconcileModel({ ...base, entries: [...m.entries, skewed] }), "R05", /exact negation/));
    assert.ok(hasFinding(reconcileModel({ ...base, entries: [...m.entries, { ...rev, source: { ...rev.source, version: 2 } }] }), "R05", /source differs/));
    const { entry: corr, action } = listedCorrection(3, [{ member: A, deltaMinor: 5 }, { member: C, deltaMinor: -5 }], [{ from: C, to: A, amountMinor: 5 }]);
    const revCorr = { ...reversalOf(corr, 4), source: { type: "expense", id: m.one.doc._id, version: 1 } };
    assert.ok(hasFinding(reconcileModel({ ...m, group: { ...m.group, ledgerSeq: 4 }, entries: [...m.entries, corr, revCorr], recoveryActions: [action] }), "R05", /non-expense/));
  });

  test("R06 active expense: no live entry, two live entries, wrong version, wrong currentLedgerEntry", () => {
    assert.ok(hasFinding(corrupt((m) => (m.expenses[0].currentLedgerEntry = id())), "R06", /currentLedgerEntry/));
    assert.ok(hasFinding(corrupt((m) => (m.expenses[0].version = 2)), "R06", /version/));
    const none = corrupt((m) => {
      m.entries[0].source.id = m.two.doc._id; // the first expense loses its entry, the second has two
    });
    assert.ok(hasFinding(none, "R06", /0 un-reversed/));
    assert.ok(hasFinding(none, "R06", /2 un-reversed/));
  });

  test("R07 deleted expense: un-reversed entry, currentLedgerEntry kept", () => {
    const r = corrupt((m) => {
      m.expenses[0].status = "deleted";
      m.group.expenseCount = 1;
    });
    assert.ok(hasFinding(r, "R07", /un-reversed/));
    assert.ok(hasFinding(r, "R07", /currentLedgerEntry/));
  });

  test("R08 documents: amount, payers, shares, split input, uncomputable input, D ≠ L", () => {
    assert.ok(hasFinding(corrupt((m) => Object.assign(m.expenses[0], { amountMinor: 901 })), "R08"));
    assert.ok(hasFinding(corrupt((m) => (m.expenses[0].payers[0].paidMinor = 899)), "R08"));
    assert.ok(hasFinding(corrupt((m) => (m.expenses[0].shares[0].shareMinor += 1)), "R08", /shares/));
    assert.ok(hasFinding(corrupt((m) => (m.expenses[0].splitInput.participants = [A, B])), "R08"));
    assert.ok(hasFinding(corrupt((m) => (m.expenses[0].splitMethod = "nonsense")), "R08", /recomputed/));
    assert.ok(hasFinding(corrupt((m) => (m.expenses[0].currency = "USD")), "R08", /currency|recomputed/));
    // the entry changed consistently (balanced, edges right, cache follows): only the document comparison catches it
    const r = corrupt((m) => {
      const e = m.entries[0];
      e.postings = e.postings.map((p) => ({ ...p, deltaMinor: p.member === A ? p.deltaMinor + 10 : p.member === B ? p.deltaMinor - 10 : p.deltaMinor }));
      e.edges = e.edges.map((x) => (x.from === B && x.to === A ? { ...x, amountMinor: x.amountMinor + 10 } : x));
      m.group = membersWith(m.group, { [A]: 10, [B]: -10 });
    });
    assert.deepEqual(failing(r), ["R08"]);
  });

  test("R09: orphan expense entries; corrections only with their own group's recovery action", () => {
    assert.deepEqual(failing(corrupt((m) => m.expenses.shift() && (m.group.expenseCount = 1))), ["R09"]);
    const m = model();
    const { entry, action } = listedCorrection(3, [{ member: A, deltaMinor: 5 }, { member: C, deltaMinor: -5 }], [{ from: C, to: A, amountMinor: 5 }]);
    const group = membersWith({ ...m.group, ledgerSeq: 3 }, { [A]: 5, [C]: -5 });
    const run = (actions) => reconcileModel({ ...m, group, entries: [...m.entries, entry], recoveryActions: actions });
    assert.equal(run([action]).clean, true, JSON.stringify(run([action]).findings));
    assert.deepEqual(failing(run([])), ["R09"]);
    assert.deepEqual(failing(run([{ ...action, group: hex(0x77) }])), ["R09"], "action of another group");
    assert.deepEqual(failing(run([{ ...action, _id: id() }])), ["R09"], "listed by an action that isn't its source");
    assert.deepEqual(failing(run([{ ...action, ledgerEntryIds: "all" }])), ["R09"], "malformed action");
    // D excludes corrections: D ≠ L as a vector, but per document they agree
    assert.notDeepEqual(run([action]).report.vectors.D, run([action]).report.vectors.L);
  });

  test("R10: settlement, waiver and settlement_reversal entries without a settlement document", () => {
    for (const kind of ["settlement", "waiver", "settlement_reversal"]) {
      const r = corrupt((m) => m.entries.push({ ...clone(m.entries[1]), _id: id(), sequence: 3, kind, source: { type: "settlement", id: id(), version: 1 } }) && (m.group.ledgerSeq = 3));
      assert.ok(hasFinding(r, "R10"), kind);
    }
  });

  test("R13 cache: drift, offsetting drift, missing and unsafe cached balances", () => {
    const offset = corrupt((m) => (m.group = membersWith(m.group, { [A]: 100, [B]: -100 })));
    assert.deepEqual(failing(offset), ["R13"]);
    assert.equal(offset.lockReason, "cache_drift");
    assert.deepEqual(failing(corrupt((m) => delete m.group.members[1].balanceMinor)), ["R13"]);
    assert.deepEqual(failing(corrupt((m) => (m.group.members[1].balanceMinor = 0.5))), ["R13"]);
    assert.deepEqual(failing(corrupt((m) => (m.group.members[1].balanceMinor = null))), ["R13"]);
  });

  test("R14: a former member with a non-zero balance; at zero is fine", () => {
    assert.deepEqual(failing(corrupt((m) => (m.group.members[0].status = "left"))), ["R14"]);
    assert.equal(corrupt((m) => (m.group.members[1].status = "left")).clean, true, "B is at 0");
  });

  test("R15: expenseCount is a warning only", () => {
    const r = corrupt((m) => (m.group.expenseCount = 7));
    assert.equal(r.clean, true);
    assert.deepEqual(r.findings.map((f) => [f.code, f.severity]), [["R15", "warning"]]);
  });

  test("lock reason: cache_drift only when R13 is the only failing check (warnings don't count; P6)", () => {
    const drift = (m) => (m.group = membersWith(m.group, { [A]: 1, [B]: -1 }));
    assert.equal(corrupt(drift).lockReason, "cache_drift");
    assert.equal(corrupt((m) => drift(m) && (m.group.expenseCount = 5)).lockReason, "cache_drift", "R15 is a warning");
    assert.equal(corrupt((m) => drift(m) && (m.group.members[2].status = "left")).lockReason, "reconciliation_failed");
    assert.equal(corrupt((m) => drift(m) && (m.entries[0].currency = "USD")).lockReason, "reconciliation_failed");
  });
});

describe("pure core: checkpoints (R16) with report linkage", () => {
  /** A real checkpoint at `at`: the clean report of the ledger prefix and the checkpoint built from it. */
  const makeCheckpoint = (m, at) => {
    const entries = m.entries.filter((e) => e.sequence <= at);
    const sums = new Map();
    for (const e of entries) for (const p of e.postings) sums.set(p.member, (sums.get(p.member) || 0) + p.deltaMinor);
    const live = new Set(entries.map((e) => e.source.id));
    const expenses = m.expenses.filter((x) => live.has(x._id));
    const group = { ...m.group, ledgerSeq: at, expenseCount: expenses.length, members: m.group.members.map((x) => ({ ...x, balanceMinor: sums.get(x._id) || 0 })) };
    const prefix = reconcileModel({ group, entries, expenses });
    assert.equal(prefix.clean, true, JSON.stringify(prefix.findings));
    const report = { _id: id(), group: G, sequence: at, purpose: "checkpoint", writeSeq: prefix.writeSeq, reportHash: prefix.reportHash, report: prefix.reportText };
    const body = { group: G, sequence: at, entryCount: at, balances: checkpointRules.rowsFromVector(prefix.report.vectors.L) };
    const cp = { _id: id(), ...body, balancesHash: checkpointRules.balancesHashOf(body), reportId: report._id, reportHash: report.reportHash };
    return { cp, report, prefix };
  };
  const run = (m, pairs, extra = {}) => reconcileModel({ ...m, checkpoints: pairs.map((x) => x.cp), checkpointReports: pairs.map((x) => x.report).filter(Boolean), ...extra });
  const rehash = (cp) => ({ ...cp, balancesHash: checkpointRules.balancesHashOf(cp) });

  test("valid checkpoints (middle and last sequence) pass", () => {
    const m = model();
    const r = run(m, [makeCheckpoint(m, 2), makeCheckpoint(m, 1)]);
    assert.equal(r.clean, true, JSON.stringify(r.findings));
    assert.deepEqual(r.report.checkpoints, [{ sequence: 1, ok: true }, { sequence: 2, ok: true }]);
  });

  test("report linkage: missing, wrong id, wrong hash, other group, other sequence, failed report, wrong purpose, altered text", () => {
    const m = model();
    const good = makeCheckpoint(m, 1);
    const other = makeCheckpoint(m, 2);
    const failedRun = reconcileModel({ ...m, group: membersWith(m.group, { [A]: 1, [B]: -1 }) });
    const cases = [
      ["missing report", { ...good, report: null }, /missing/],
      ["wrong report id", { cp: { ...good.cp, reportId: other.report._id }, report: other.report }, /another sequence|reportHash differs|differ/],
      ["wrong report hash", { cp: { ...good.cp, reportHash: other.report.reportHash }, report: good.report }, /reportHash differs/],
      ["report from another group", { ...good, report: { ...good.report, group: hex(0x77) } }, /another group/],
      ["report at another sequence", { ...good, report: { ...good.report, sequence: 2 } }, /another sequence/],
      ["failed report", { ...good, report: { ...good.report, report: failedRun.reportText, reportHash: failedRun.reportHash }, cp: { ...good.cp, reportHash: failedRun.reportHash } }, /not a clean|another group or sequence/],
      ["purpose failure", { ...good, report: { ...good.report, purpose: "failure" } }, /purpose/],
      ["text altered, hash kept", { ...good, report: { ...good.report, report: good.report.report.replace('"result":"clean"', '"result":"failed"') } }, /doesn't match its hash|not a clean/],
    ];
    for (const [label, pair, detail] of cases) {
      const r = run(m, [pair]);
      assert.deepEqual(failing(r), ["R16"], label);
      assert.ok(hasFinding(r, "R16", detail), `${label}: ${JSON.stringify(r.findings)}`);
    }
  });

  test("content: altered balances, altered balancesHash, entry count, malformed rows, duplicates, beyond ledgerSeq, another group", () => {
    const m = model();
    const good = makeCheckpoint(m, 1);
    const altered = { ...good.cp, balances: good.cp.balances.map((row, i) => (i === 0 ? { ...row, balanceMinor: row.balanceMinor + 1 } : row)) };
    const cases = [
      ["altered balances (hash kept)", { ...good, cp: altered }, /balancesHash doesn't match/],
      ["altered balances (hash recomputed): report linkage catches it", { ...good, cp: rehash(altered) }, /differ from the report/],
      ["altered balancesHash", { ...good, cp: { ...good.cp, balancesHash: "0".repeat(64) } }, /balancesHash/],
      ["entry count", { ...good, cp: { ...good.cp, entryCount: 2 } }, /entryCount/],
      ["zero row", { ...good, cp: { ...good.cp, balances: [...good.cp.balances, { member: hex(0xffff), balanceMinor: 0 }] } }, /non-zero/],
      ["unsorted rows", { ...good, cp: { ...good.cp, balances: [...good.cp.balances].reverse() } }, /sorted/],
      ["unsafe balance", { ...good, cp: { ...good.cp, balances: [{ member: A, balanceMinor: 2 ** 60 }] } }, /safe integer/],
      ["bad member id", { ...good, cp: { ...good.cp, balances: [{ member: "x", balanceMinor: 5 }] } }, /member id/],
      ["balances missing", { ...good, cp: { ...good.cp, balances: undefined } }, /array/],
      ["another group", { ...good, cp: { ...good.cp, group: hex(0x77) } }, /another group/],
      ["sequence 0", { ...good, cp: { ...good.cp, sequence: 0, entryCount: 0 } }, /sequence/],
    ];
    for (const [label, pair, detail] of cases) {
      const r = run(m, [pair]);
      assert.deepEqual(failing(r), ["R16"], label);
      assert.ok(hasFinding(r, "R16", detail), `${label}: ${JSON.stringify(r.findings)}`);
      assert.deepEqual(r.report.checkpoints.map((x) => x.ok), [false], label);
    }
    assert.ok(hasFinding(run(m, [good, good]), "R16", /two checkpoints/));
    // beyond ledgerSeq: a valid-looking checkpoint at 2 in a ledger that stops at 1
    const shorter = { ...m, group: { ...m.group, ledgerSeq: 1, expenseCount: 1, members: makeCheckpoint(m, 1).prefix.report.vectors.L.map((v) => ({ _id: v.member, status: "active", balanceMinor: v.minor })) }, entries: [m.entries[0]], expenses: [m.expenses[0]] };
    assert.ok(hasFinding(run(shorter, [makeCheckpoint(m, 2)]), "R16", /beyond ledgerSeq/));
  });

  test("a checkpoint can't hide corruption before it, and corruption after it is still found", () => {
    const m = model();
    const pair = makeCheckpoint(m, 1);
    // amounts swapped between members inside entry 1: the checkpoint (made before) no longer matches the recomputed prefix
    const swapped = clone(m);
    const p = swapped.entries[0].postings;
    [p[0].deltaMinor, p[1].deltaMinor] = [p[1].deltaMinor, p[0].deltaMinor];
    assert.ok(failing(run(swapped, [pair])).includes("R16"));
    // an entry before the checkpoint removed → count differs
    const removed = clone(m);
    removed.entries.shift();
    assert.ok(hasFinding(run(removed, [pair]), "R16", /entries up to it/));
    // tampering AFTER the checkpoint: the checkpoint itself is fine, the other checks catch it
    const after = clone(m);
    after.entries[1].postings[0].deltaMinor += 1;
    const r = run(after, [pair]);
    assert.deepEqual(r.report.checkpoints, [{ sequence: 1, ok: true }]);
    assert.ok(failing(r).includes("R03"));
    // L is always recomputed from sequence 1: a checkpoint never seeds it
    assert.notDeepEqual(run(swapped, [pair]).report.vectors.L, reconcileModel(m).report.vectors.L);
  });
});

describe("pure core: limits, safe integers, binding and determinism", () => {
  test("findings are capped per code with a count of the rest", () => {
    const m = model();
    const orphans = Array.from({ length: MAX_FINDINGS_PER_CODE + 5 }, (_, i) => ({ ...m.entries[1], _id: id(), sequence: 3 + i, source: { type: "expense", id: id(), version: 1 } }));
    const r = reconcileModel({ ...m, entries: [...m.entries, ...orphans], group: { ...m.group, ledgerSeq: 2 + orphans.length } });
    const r09 = r.findings.filter((f) => f.code === "R09");
    assert.equal(r09.length, MAX_FINDINGS_PER_CODE + 1);
    assert.match(r09[r09.length - 1].detail, /^5 more finding/);
  });

  test("sums beyond the safe range are reported exactly, never rounded; the report stays canonical", () => {
    const big = Number.MAX_SAFE_INTEGER;
    const one = listedCorrection(1, [{ member: A, deltaMinor: big }, { member: B, deltaMinor: -big }], [{ from: B, to: A, amountMinor: big }]);
    const two = listedCorrection(2, [{ member: A, deltaMinor: big }, { member: B, deltaMinor: -big }], [{ from: B, to: A, amountMinor: big }]);
    const group = { _id: G, ledgerSeq: 2, writeSeq: 1, currency: "INR", expenseCount: 0, members: [A, B].map((x) => ({ _id: x, status: "active", balanceMinor: 0 })) };
    const r = reconcileModel({ group, entries: [one.entry, two.entry], recoveryActions: [one.action, two.action] });
    assert.equal(r.report.vectors.L.find((x) => x.member === A).minor, `${2n * BigInt(big)}`);
    assert.equal(r.report.vectors.L.find((x) => x.member === B).minor, `${-2n * BigInt(big)}`);
    assert.deepEqual(failing(r), ["R13"]);
    assert.match(r.reportHash, /^[a-f0-9]{64}$/);
  });

  test("deterministic: same input → same hash; entry order doesn't matter; hash = domainHash(report)", () => {
    const m = model();
    const one = reconcileModel(m);
    assert.equal(reconcileModel(clone(m)).reportHash, one.reportHash);
    assert.equal(reconcileModel({ ...m, entries: [...m.entries].reverse() }).reportHash, one.reportHash);
    assert.equal(one.reportHash, domainHash(CONTEXTS.reconciliationReport, one.reportText));
    assert.equal(canonicalize(JSON.parse(one.reportText)), one.reportText, "stored text is canonical");
  });

  test("the report binds the records examined: any change to an examined field changes the hash", () => {
    const m = model();
    const base = reconcileModel(m);
    const changed = [
      ["writeSeq", (x) => (x.group.writeSeq = 10)],
      ["different ids, same amounts", () => null],
      ["item label in split input", (x) => (x.expenses[0].splitInput.note = "label")],
      ["member status (zero balance)", (x) => (x.group.members[1].status = "left")],
      ["expense id type (string vs ObjectId-like)", (x) => { const hexId = x.expenses[1].currentLedgerEntry; x.expenses[1].currentLedgerEntry = { _bsontype: "ObjectId", toHexString: () => hexId }; }],
      ["recovery action added", (x) => (x.recoveryActions = [{ _id: id(), group: G, ledgerEntryIds: [] }])],
      ["checkpoint field outside the comparison", (x) => (x.checkpoints = [{ ...cp0(x), balancesHash: "f".repeat(64) }])],
    ];
    function cp0(x) {
      return { _id: hex(0x5555), group: G, sequence: 2, entryCount: 2, balances: base.report.vectors.L.filter((v) => v.minor !== 0).map((v) => ({ member: v.member, balanceMinor: v.minor })) };
    }
    for (const [label, fn] of changed) {
      const x = label.startsWith("different ids") ? model() : clone(m);
      fn(x);
      assert.notEqual(reconcileModel(x).reportHash, base.reportHash, label);
    }
    // non-examined fields (names, timestamps, notes, lock state) don't change it
    const y = clone(m);
    Object.assign(y.group, { name: "Renamed", financialLock: { state: "locked" }, updatedAt: new Date() });
    Object.assign(y.expenses[0], { description: "Dinner", notes: "x", createdAt: new Date() });
    y.entries[0].createdAt = new Date();
    assert.equal(reconcileModel(y).reportHash, base.reportHash);
    assert.doesNotMatch(reconcileModel(y).reportText, /Renamed|Dinner|createdAt/);
  });

  test("fingerprint keeps types apart; the reconciler can't be reused", () => {
    assert.notDeepEqual(fingerprint({ a: 1 }), fingerprint({ a: "1" }));
    assert.deepEqual(fingerprint({ a: -0, b: 1.5, c: undefined, d: [null] }), { a: { $num: "-0" }, b: { $num: "1.5" }, d: [null] });
    assert.deepEqual(fingerprint(new Date(0)), { $date: "1970-01-01T00:00:00.000Z" });
    const r = createReconciler(model());
    r.finish();
    assert.throws(() => r.finish(), /twice/);
    assert.throws(() => r.addEntry({}), /after finish/);
  });
});

describe("canonical JSON and domain-separated hashes (S4)", () => {
  test("keys sorted by UTF-16 code units, no whitespace, JSON.stringify escaping", () => {
    assert.equal(canonicalize({ b: 1, a: [true, null, "x"], A: { z: "é\n " } }), '{"A":{"z":"é\\n "},"a":[true,null,"x"],"b":1}');
    assert.equal(canonicalize({ "é": 1, z: 2, "😀": 3 }), '{"z":2,"é":1,"😀":3}');
  });

  test("refuses everything outside the restricted model", () => {
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [1, , 2];
    for (const bad of [1.5, -0, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, 10n, undefined, () => 1, new Date(0), new Map(), Symbol("s"), { a: undefined }, [1, undefined], sparse, { [Symbol("k")]: 1 }]) {
      assert.throws(() => canonicalize(bad), /canonical/, String(typeof bad));
    }
    class Thing {}
    assert.throws(() => canonicalize(new Thing()), /plain objects/);
    assert.equal(canonicalize(Object.assign(Object.create(null), { k: 1 })), '{"k":1}');
  });

  test("hash = SHA-256(context ‖ 0x00 ‖ bytes); unknown contexts are refused; contexts are separated", () => {
    const { text, hash } = hashValue(CONTEXTS.reconciliationReport, { v: 1 });
    const expected = crypto.createHash("sha256").update(`${CONTEXTS.reconciliationReport}\u0000${text}`, "utf8").digest("hex");
    assert.equal(hash, expected);
    assert.notEqual(hash, crypto.createHash("sha256").update(text).digest("hex"));
    assert.notEqual(hash, domainHash(CONTEXTS.reconciliationInput, text));
    assert.throws(() => domainHash("daily-routine/split-settle/other/v1", text), /unknown hash context/);
    assert.throws(() => createDigest("nope"), /unknown hash context/);
    const d = createDigest(CONTEXTS.reconciliationInput);
    d.add({ a: 1 });
    d.add([2]);
    const expectedDigest = crypto.createHash("sha256").update(`${CONTEXTS.reconciliationInput}\u0000{"a":1}\n[2]\n`, "utf8").digest("hex");
    assert.deepEqual(d.digest(), { count: 2, hash: expectedDigest });
  });
});
