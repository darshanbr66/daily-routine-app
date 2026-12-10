/**
 * Step 4.3 — fail closed without snapshot reads (R2): on a standalone
 * MongoDB the probe fails, a reconciliation run is "unavailable" with no
 * partial result, and nothing can be recorded (no lock, no report).
 */
process.env.TEST_TOPOLOGY = "standalone";
const { assertLocalDatabase } = require("../helpers/isolation");

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");

let mongod;
let svc;

before(async () => {
  process.env.SPLIT_SETTLE_ENABLED = "true";
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assertLocalDatabase(uri);
  await mongoose.connect(uri);
  svc = require("../../src/services/split/reconciliation.service.js");
});
after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

test("standalone: probe fails, runs are unavailable, nothing is recorded", async () => {
  const groups = mongoose.connection.collection("split_groups");
  const member = new mongoose.Types.ObjectId();
  // a group with cache drift that a working reconciliation would lock
  const { insertedId } = await groups.insertOne({
    name: "Trip",
    status: "active",
    currency: "INR",
    ledgerSeq: 0,
    writeSeq: 0,
    expenseCount: 0,
    members: [{ _id: member, displayName: "A", role: "owner", status: "active", balanceMinor: 5 }],
    financialLock: { state: "unlocked" },
  });

  const probe = await svc.probeSnapshot();
  assert.equal(probe.ok, false);
  assert.ok(["snapshot_unsupported", "snapshot_time_missing", "read_failed"].includes(probe.reason), probe.reason);

  const run = await svc.reconcileGroup(insertedId);
  assert.equal(run.status, "unavailable");
  assert.equal(run.result, undefined);
  assert.deepEqual(await svc.recordResult(run), { recorded: false, outcome: "not_recordable" });

  const stored = await groups.findOne({ _id: insertedId });
  assert.equal(stored.financialLock.state, "unlocked");
  assert.equal(stored.writeSeq, 0);
  assert.equal(await mongoose.connection.collection("split_reconciliation_reports").countDocuments({}), 0);
});
