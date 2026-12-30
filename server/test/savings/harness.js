/** Real app + throwaway local MongoDB for the savings suites. */
process.env.TEST_TOPOLOGY = process.env.TEST_TOPOLOGY || "replset";
const { assertLocalDatabase } = require("../helpers/isolation");

require("../../src/config/mail").sendEmail = async () => ({});

const crypto = require("node:crypto");
const mongoose = require("mongoose");
const request = require("supertest");

const base = "/api/v1/savings";

const createHarness = () => {
  const h = { users: {}, base };
  let mongod;

  h.start = async ({ topology = "replset" } = {}) => {
    const { MongoMemoryReplSet, MongoMemoryServer } = require("mongodb-memory-server");
    mongod =
      topology === "replset"
        ? await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } })
        : await MongoMemoryServer.create();
    assertLocalDatabase(mongod.getUri());
    await mongoose.connect(mongod.getUri());

    h.app = require("../../src/app");
    h.User = require("../../src/models/User");
    h.Entry = require("../../src/models/savings/SavingsEntry");
    h.Event = require("../../src/models/savings/SavingsEvent");
    h.Account = require("../../src/models/savings/SavingsExtraAccount");
    h.Tx = require("../../src/models/savings/SavingsExtraTransaction");
    h.Preference = require("../../src/models/savings/SavingsReminderPreference");
    h.Plan = require("../../src/models/savings/SavingsPlan");
    h.Settings = require("../../src/models/savings/SavingsSettings");
    h.Reminder = require("../../src/models/savings/SavingsReminder");
    await Promise.all([h.Entry, h.Event, h.Account, h.Tx, h.Preference, h.Plan, h.Settings, h.Reminder].map((model) => model.init()));
  };

  h.stop = async () => {
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
  };

  /** `start`: the chosen start date; null for someone who hasn't chosen. */
  h.makeUser = async (key, role = "user", start = "2027-01-01") => {
    const { generateAccessToken } = require("../../src/utils/jwt");
    const email = `${key}@example.test`;
    const user = await h.User.create({ firstName: key, lastName: "Test", email, password: "x".repeat(60), role });
    if (start) await h.Plan.create({ user: user._id, startDate: start, endDate: require("../../src/services/savings/challenge").lastDate(Number(start.slice(0, 4)), start) });
    h.users[key] = { id: String(user._id), token: generateAccessToken({ id: user._id, email, role }) };
  };

  h.auth = (who) => ({ Authorization: `Bearer ${h.users[who].token}` });
  h.setStart = (who, body) => request(h.app).put(`${base}/start-date`).set(h.auth(who)).send(body);
  h.years = (who) => request(h.app).get(`${base}/years`).set(h.auth(who));
  h.year = (who, year) => request(h.app).get(`${base}/years/${year}`).set(h.auth(who));
  h.put = (who, year, day, body) =>
    request(h.app).put(`${base}/years/${year}/entries/${day}`).set(h.auth(who)).send(body);
  h.history = (who, year, query = {}) =>
    request(h.app).get(`${base}/years/${year}/history`).query(query).set(h.auth(who));

  h.extra = (who) => request(h.app).get(`${base}/extra`).set(h.auth(who));
  h.ledger = (who, query = {}) => request(h.app).get(`${base}/extra/transactions`).query(query).set(h.auth(who));
  h.newKey = () => crypto.randomBytes(16).toString("hex");
  h.deposit = (who, amount, key = h.newKey()) =>
    request(h.app).post(`${base}/extra/deposits`).set(h.auth(who)).set("Idempotency-Key", key).send({ amount });
  h.allocate = (who, year, day, amount, key = h.newKey()) =>
    request(h.app).post(`${base}/years/${year}/entries/${day}/allocations`).set(h.auth(who)).set("Idempotency-Key", key).send({ amount });
  h.reverse = (who, id) => request(h.app).post(`${base}/extra/transactions/${id}/reversal`).set(h.auth(who));

  h.day = (who, year, day) => request(h.app).get(`${base}/years/${year}/entries/${day}`).set(h.auth(who));
  h.add = (who, year, day, amount, key = h.newKey()) =>
    request(h.app).post(`${base}/years/${year}/entries/${day}/additional`).set(h.auth(who)).set("Idempotency-Key", key).send({ amount });
  h.undoAdd = (who, id) => request(h.app).post(`${base}/additional/${id}/reversal`).set(h.auth(who));

  h.reminders = (who) => request(h.app).get(`${base}/reminders`).set(h.auth(who));
  h.setReminders = (who, body) => request(h.app).patch(`${base}/reminders`).set(h.auth(who)).send(body);
  h.sendCode = (who) => request(h.app).post(`${base}/reminders/email-code`).set(h.auth(who));
  h.viewCode = (body) => request(h.app).post(`${base}/reminders/email-code/view`).send(body);
  h.confirmCode = (who, code) => request(h.app).post(`${base}/reminders/email-code/confirm`).set(h.auth(who)).send({ code });

  return h;
};

module.exports = { createHarness, base };
