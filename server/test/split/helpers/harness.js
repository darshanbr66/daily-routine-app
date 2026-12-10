/**
 * Shared harness for the Phase 3 integration suites: a single-node replica
 * set (or standalone), the real app, test users and request helpers.
 * Phase 2 suites keep their own setup unchanged.
 */
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const { assertLocalDatabase } = require("../../helpers/isolation");

require("../../../src/config/mail").sendEmail = async () => ({});

const request = require("supertest");
const mongoose = require("mongoose");

const base = "/api/v1/split";
const newKey = () => crypto.randomBytes(12).toString("base64url");

const createHarness = () => {
  const h = { users: {}, mongod: null, app: null, base, newKey };

  h.as = (who) => ({ Authorization: `Bearer ${h.users[who].token}` });
  h.api = () => request(h.app);

  h.expectStatus = (res, status, code) => {
    assert.equal(res.status, status, `${res.req && res.req.method} ${res.req && res.req.path} → ${JSON.stringify(res.body)}`);
    if (code) assert.equal(res.body.code, code, JSON.stringify(res.body));
    return res.body;
  };

  h.start = async ({ topology = "replset" } = {}) => {
    process.env.SPLIT_SETTLE_ENABLED = "true";
    process.env.SPLIT_RECEIPT_UPLOADS_ENABLED = "true";
    for (const name of ["SPLIT_GROUP_WRITE_LIMIT", "SPLIT_INVITE_LIMIT", "SPLIT_FINANCIAL_WRITE_LIMIT", "SPLIT_PREVIEW_LIMIT", "SPLIT_RECEIPT_LIMIT"]) {
      process.env[name] = "100000";
    }
    const { MongoMemoryReplSet, MongoMemoryServer } = require("mongodb-memory-server");
    h.mongod =
      topology === "replset"
        ? await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } })
        : await MongoMemoryServer.create();
    h.uri = h.mongod.getUri();
    assertLocalDatabase(h.uri);
    await mongoose.connect(h.uri);
    h.app = require("../../../src/app.js");
    h.User = require("../../../src/models/User.js");
    const { generateAccessToken } = require("../../../src/utils/jwt.js");
    h.generateAccessToken = generateAccessToken;
    const models = [
      "SplitGroup",
      "SplitActivity",
      "SplitInvite",
      "SplitIdempotencyKey",
      "SplitExpense",
      "SplitExpenseRevision",
      "SplitLedgerEntry",
      "SplitReceiptQuota",
      "SplitReconciliationReport",
      "SplitLedgerCheckpoint",
    ];
    for (const name of models) h[name] = require(`../../../src/models/split/${name}.js`);
    if (topology === "replset") await Promise.all(models.map((name) => h[name].init()));
  };

  h.stop = async () => {
    await mongoose.disconnect();
    if (h.mongod) await h.mongod.stop();
  };

  h.makeUser = async (key, firstName, lastName) => {
    const email = `${key}@example.test`;
    const user = await h.User.create({ firstName, lastName, email, password: "x".repeat(60) });
    h.users[key] = { id: String(user._id), token: h.generateAccessToken({ id: user._id, email, role: "user" }) };
  };

  /** Group with owner a, admin b, members c and d; returns member ids by key. */
  h.group = async (owner = "a", others = ["b", "c", "d"], body = {}) => {
    let res = await h
      .api()
      .post(`${base}/groups`)
      .set(h.as(owner))
      .send({ name: "Trip", members: others.map((k) => ({ userId: h.users[k].id })), ...body });
    let view = h.expectStatus(res, 201).data;
    const m = {};
    for (const key of [owner, ...others]) m[key] = view.members.find((x) => x.userId === h.users[key].id).id;
    if (others.includes("b")) {
      res = await h.api().patch(`${base}/groups/${view.id}/members/${m.b}`).set(h.as(owner)).send({ role: "admin" });
      view = h.expectStatus(res, 200).data;
    }
    return { id: view.id, view, m };
  };

  h.expenseBody = (m, overrides = {}) => ({
    description: "Dinner",
    category: "food",
    expenseDate: new Date().toISOString().slice(0, 10),
    currency: "INR",
    amountMinor: 90000,
    payers: [{ memberId: m.a, paidMinor: 90000 }],
    splitMethod: "equal",
    splitInput: { participants: [m.a, m.b, m.c] },
    ...overrides,
  });

  h.create = (who, groupId, body, key = newKey()) =>
    h.api().post(`${base}/groups/${groupId}/expenses`).set(h.as(who)).set("Idempotency-Key", key).send(body);
  h.edit = (who, groupId, expenseId, body, key = newKey()) =>
    h.api().put(`${base}/groups/${groupId}/expenses/${expenseId}`).set(h.as(who)).set("Idempotency-Key", key).send(body);
  h.del = (who, groupId, expenseId, version, key = newKey()) =>
    h.api().delete(`${base}/groups/${groupId}/expenses/${expenseId}?version=${version}`).set(h.as(who)).set("Idempotency-Key", key);
  h.restore = (who, groupId, expenseId, version, key = newKey()) =>
    h.api().post(`${base}/groups/${groupId}/expenses/${expenseId}/restore`).set(h.as(who)).set("Idempotency-Key", key).send({ version });

  /**
   * The documented client behaviour for 503 TRY_AGAIN (API §1): retry with
   * the SAME Idempotency-Key. Used by load tests, where the ~5 s budget
   * can run out on a busy machine; a retry must never create a second expense.
   */
  h.createRetrying = async (who, groupId, body, key = newKey(), attempts = 6) => {
    let res;
    for (let i = 0; i < attempts; i += 1) {
      res = await h.create(who, groupId, body, key);
      if (!(res.status === 503 && res.body.code === "TRY_AGAIN")) return res;
    }
    return res;
  };

  h.created = async (who, groupId, body) => h.expectStatus(await h.create(who, groupId, body), 201).data;

  /** Editable fields of an expense view, ready to PUT back. */
  h.editable = (expense, overrides = {}) => ({
    description: expense.description,
    category: expense.category,
    expenseDate: expense.expenseDate,
    notes: expense.notes,
    currency: expense.currency,
    amountMinor: expense.amountMinor,
    payers: expense.payers.map((p) => ({ memberId: p.memberId, paidMinor: p.paidMinor })),
    splitMethod: expense.splitMethod,
    splitInput: expense.splitInput,
    version: expense.version,
    ...overrides,
  });

  h.balances = async (groupId) => {
    const group = await mongoose.connection.collection("split_groups").findOne({ _id: new mongoose.Types.ObjectId(groupId) });
    return Object.fromEntries(group.members.map((x) => [String(x._id), x.balanceMinor || 0]));
  };

  h.counts = async (groupId) => {
    const id = new mongoose.Types.ObjectId(groupId);
    const db = mongoose.connection;
    const group = await db.collection("split_groups").findOne({ _id: id });
    return {
      expenses: await db.collection("split_expenses").countDocuments({ group: id }),
      entries: await db.collection("split_ledger_entries").countDocuments({ group: id }),
      revisions: await db.collection("split_expense_revisions").countDocuments({ group: id }),
      activities: await db.collection("split_activities").countDocuments({ group: id }),
      keys: await db.collection("split_idempotency_keys").countDocuments({}),
      ledgerSeq: group.ledgerSeq,
      expenseCount: group.expenseCount || 0,
      balances: Object.fromEntries(group.members.map((x) => [String(x._id), x.balanceMinor || 0])),
    };
  };

  return h;
};

module.exports = { createHarness, newKey, base };
