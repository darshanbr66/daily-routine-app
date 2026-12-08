/**
 * Split & Settle on a standalone MongoDB (no replica set): there is no
 * non-transactional fallback (ADR-004), so every write is refused with
 * 503 TRANSACTIONS_UNAVAILABLE and nothing is stored. Reads still work.
 */
process.env.TEST_TOPOLOGY = "standalone";
const { assertLocalDatabase } = require("../helpers/isolation");

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

require("../../src/config/mail").sendEmail = async () => ({});

const { MongoMemoryServer } = require("mongodb-memory-server");
const request = require("supertest");
const mongoose = require("mongoose");

let mongod;
let app;
let token;
let SplitGroup;
let SplitActivity;

before(async () => {
  process.env.SPLIT_SETTLE_ENABLED = "true";
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assertLocalDatabase(uri);
  await mongoose.connect(uri);
  app = require("../../src/app.js");
  const User = require("../../src/models/User.js");
  SplitGroup = require("../../src/models/split/SplitGroup.js");
  SplitActivity = require("../../src/models/split/SplitActivity.js");
  const { generateAccessToken } = require("../../src/utils/jwt.js");
  const user = await User.create({ firstName: "Solo", lastName: "User", email: "solo@example.test", password: "x".repeat(60) });
  token = generateAccessToken({ id: user._id, email: user.email, role: "user" });
});

after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test("writes are refused with 503 TRANSACTIONS_UNAVAILABLE; nothing is stored", async () => {
  const auth = { Authorization: `Bearer ${token}` };
  const created = await request(app).post("/api/v1/split/groups").set(auth).send({ name: "Flat" });
  assert.equal(created.status, 503, JSON.stringify(created.body));
  assert.equal(created.body.code, "TRANSACTIONS_UNAVAILABLE");
  const direct = await request(app).post("/api/v1/split/direct").set(auth).send({ userId: new mongoose.Types.ObjectId().toHexString() });
  assert.notEqual(direct.status, 201);
  assert.equal(await SplitGroup.countDocuments(), 0);
  assert.equal(await SplitActivity.countDocuments(), 0);
});

test("reads still work", async () => {
  const res = await request(app).get("/api/v1/split/groups").set({ Authorization: `Bearer ${token}` });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, []);
});
