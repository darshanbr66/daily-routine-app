/**
 * TEST-ONLY reconciliation (Phase 3, decision C4). The full reconciliation
 * service arrives in Phase 4; until then tests prove, for a group, that
 *
 *   1. ledger sequences are 1..ledgerSeq with no gaps or duplicates,
 *   2. every entry sums to zero and its edges match its postings,
 *   3. each member's cached balanceMinor = Σ of their postings,
 *   4. Σ postings per expense = the nets of its CURRENT state
 *      (active → its paid − share; deleted → 0),
 *   5. group.expenseCount = number of active expenses,
 *   6. every active expense points at its live, unreversed entry.
 */
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const engine = require("../../../src/services/split/engine");

const reconcile = async (groupId) => {
  const id = new mongoose.Types.ObjectId(String(groupId));
  const db = mongoose.connection;
  const group = await db.collection("split_groups").findOne({ _id: id });
  const entries = await db.collection("split_ledger_entries").find({ group: id }).sort({ sequence: 1 }).toArray();
  const expenses = await db.collection("split_expenses").find({ group: id }).toArray();

  // 1
  assert.deepEqual(
    entries.map((e) => e.sequence),
    Array.from({ length: group.ledgerSeq }, (_, i) => i + 1),
    "ledger sequences must be gapless 1..ledgerSeq"
  );

  const fromLedger = new Map();
  const perExpense = new Map();
  const reversed = new Set();
  for (const entry of entries) {
    // 2
    let sum = 0n;
    for (const p of entry.postings) {
      sum += BigInt(p.deltaMinor);
      fromLedger.set(String(p.member), (fromLedger.get(String(p.member)) || 0n) + BigInt(p.deltaMinor));
      const key = String(entry.source.id);
      if (!perExpense.has(key)) perExpense.set(key, new Map());
      const m = perExpense.get(key);
      m.set(String(p.member), (m.get(String(p.member)) || 0n) + BigInt(p.deltaMinor));
    }
    assert.equal(sum, 0n, `entry ${entry.sequence} must sum to zero`);
    engine.assertEdgesMatchPostings(
      entry.postings.map((p) => ({ memberId: String(p.member), deltaMinor: p.deltaMinor })),
      entry.edges.map((e) => ({ from: String(e.from), to: String(e.to), amountMinor: e.amountMinor }))
    );
    if (entry.reverses) reversed.add(String(entry.reverses));
  }

  // 3
  for (const member of group.members) {
    assert.equal(
      BigInt(member.balanceMinor || 0),
      fromLedger.get(String(member._id)) || 0n,
      `cached balance of ${member.displayName} must equal the ledger`
    );
  }

  // 4 + 6
  for (const expense of expenses) {
    const expected = new Map();
    if (expense.status === "active") {
      for (const p of expense.payers) expected.set(String(p.member), (expected.get(String(p.member)) || 0n) + BigInt(p.paidMinor));
      for (const s of expense.shares) expected.set(String(s.member), (expected.get(String(s.member)) || 0n) - BigInt(s.shareMinor));
      const live = entries.find((e) => String(e._id) === String(expense.currentLedgerEntry));
      assert.ok(live, "active expense must point at a ledger entry");
      assert.equal(live.source.version, expense.version, "live entry must match the expense version");
      assert.ok(!reversed.has(String(live._id)), "live entry must not be reversed");
    } else {
      assert.equal(expense.currentLedgerEntry, null);
    }
    const actual = perExpense.get(String(expense._id)) || new Map();
    for (const memberId of new Set([...expected.keys(), ...actual.keys()])) {
      assert.equal(actual.get(memberId) || 0n, expected.get(memberId) || 0n, `expense ${expense.description} member ${memberId}`);
    }
  }

  // 5
  assert.equal(group.expenseCount || 0, expenses.filter((e) => e.status === "active").length, "expenseCount");

  // Phase 4 (testing strategy §2.4; phase-4 plan §0 conflict 3, Step 4.7):
  // every scenario is also checked by the production reconciler. Read-only:
  // nothing is recorded and no lock is taken here. Deleted groups are skipped
  // by the service; any other outcome must be clean.
  const run = await require("../../../src/services/split/reconciliation.service").reconcileGroup(id);
  if (group.status !== "deleted") {
    assert.equal(run.status, "clean", `reconcileGroup: ${run.status} ${JSON.stringify(run.result ? run.result.findings : run.reason)}`);
    const fromService = new Map(run.result.report.vectors.L.map((row) => [String(row.member), BigInt(row.minor)]));
    for (const member of group.members) {
      assert.equal(fromService.get(String(member._id)) || 0n, fromLedger.get(String(member._id)) || 0n, `reconcileGroup L for ${member.displayName}`);
    }
  }
  return { group, entries, expenses, run };
};

module.exports = { reconcile };
