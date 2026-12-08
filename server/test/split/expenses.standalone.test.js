/**
 * Phase 3 on a standalone MongoDB (no replica set): expense writes and
 * receipt uploads are refused with 503 TRANSACTIONS_UNAVAILABLE and
 * nothing is stored — no ledger entry, no expense, no idempotency record,
 * no GridFS file (ADR-004). The preview (no writes) and reads still work.
 */
process.env.TEST_TOPOLOGY = "standalone";
const { assertLocalDatabase } = require("../helpers/isolation");

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

require("../../src/config/mail").sendEmail = async () => ({});

const { MongoMemoryServer } = require("mongodb-memory-server");
const request = require("supertest");
const mongoose = require("mongoose");

const img = require("./helpers/images");

let mongod;
let app;
let auth;
let group;
let memberId;

before(async () => {
  await img.prepare();
  process.env.SPLIT_SETTLE_ENABLED = "true";
  process.env.SPLIT_RECEIPT_UPLOADS_ENABLED = "true";
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assertLocalDatabase(uri);
  await mongoose.connect(uri);
  app = require("../../src/app.js");
  const User = require("../../src/models/User.js");
  const SplitGroup = require("../../src/models/split/SplitGroup.js");
  const { generateAccessToken } = require("../../src/utils/jwt.js");
  const user = await User.create({ firstName: "Solo", lastName: "User", email: "solo3@example.test", password: "x".repeat(60) });
  auth = { Authorization: `Bearer ${generateAccessToken({ id: user._id, email: user.email, role: "user" })}` };
  // created directly: the API can't create groups without transactions
  group = await SplitGroup.create({
    name: "Flat",
    createdBy: user._id,
    members: [
      { user: user._id, displayName: "Solo User", role: "owner", joinedAt: new Date() },
      { user: null, displayName: "Placeholder", role: "member", joinedAt: new Date() },
    ],
  });
  memberId = group.members.map((m) => String(m._id));
});

after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const body = () => ({
  description: "Dinner",
  expenseDate: new Date().toISOString().slice(0, 10),
  currency: "INR",
  amountMinor: 1000,
  payers: [{ memberId: memberId[0], paidMinor: 1000 }],
  splitMethod: "equal",
  splitInput: { participants: memberId },
});

test("expense create is refused with 503 and nothing is stored", async () => {
  const res = await request(app).post(`/api/v1/split/groups/${group._id}/expenses`).set(auth).set("Idempotency-Key", "standalone-key-1").send(body());
  assert.equal(res.status, 503, JSON.stringify(res.body));
  assert.equal(res.body.code, "TRANSACTIONS_UNAVAILABLE");
  const db = mongoose.connection;
  for (const name of ["split_expenses", "split_ledger_entries", "split_expense_revisions", "split_idempotency_keys", "split_activities"]) {
    assert.equal(await db.collection(name).countDocuments(), 0, name);
  }
  const fresh = await db.collection("split_groups").findOne({ _id: group._id });
  assert.equal(fresh.ledgerSeq, 0);
  assert.equal(fresh.expenseCount, 0);
});

test("preview works without transactions (it writes nothing)", async () => {
  const { description, expenseDate, ...money } = body();
  assert.ok(description && expenseDate);
  const res = await request(app).post("/api/v1/split/preview").set(auth).send({ groupId: String(group._id), ...money });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.data.shares.map((s) => s.shareMinor), [500, 500]);
});

test("receipt upload is refused with 503 and the stored pending file is deleted again", async () => {
  // a bare expense document (raw insert; the API can't create one here)
  const { insertedId } = await mongoose.connection
    .collection("split_expenses")
    .insertOne({ group: group._id, status: "active", receipts: [], version: 1 });
  const res = await request(app)
    .post(`/api/v1/split/groups/${group._id}/expenses/${insertedId}/receipts`)
    .set(auth)
    .set("Idempotency-Key", "standalone-key-2")
    .attach("file", img.jpeg(), { filename: "r.jpg", contentType: "image/jpeg" });
  assert.equal(res.status, 503, JSON.stringify(res.body));
  assert.equal(res.body.code, "TRANSACTIONS_UNAVAILABLE");
  assert.equal(await mongoose.connection.collection("splitReceipts.files").countDocuments(), 0);
  assert.equal(await mongoose.connection.collection("splitReceipts.chunks").countDocuments(), 0);
  await mongoose.connection.collection("split_expenses").deleteOne({ _id: insertedId });
});

test("reads still work", async () => {
  const res = await request(app).get(`/api/v1/split/groups/${group._id}/expenses`).set(auth);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.items, []);
});
