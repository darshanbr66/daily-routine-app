/** Real app + throwaway local MongoDB for the admin and announcement suites. */
process.env.TEST_TOPOLOGY = "replset";
const { assertLocalDatabase } = require("../helpers/isolation");

const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const request = require("supertest");

const API = "/api/v1";
const PASSWORD = "Password1!";

const createHarness = () => {
  const h = { users: {}, PASSWORD, API };
  let mongod;

  h.start = async () => {
    const { MongoMemoryReplSet } = require("mongodb-memory-server");
    mongod = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
    assertLocalDatabase(mongod.getUri());
    await mongoose.connect(mongod.getUri());
    h.app = require("../../src/app");
    for (const name of [
      "User", "UserSession", "Task", "Habit", "Goal", "Event", "Note", "Routine",
      "AdminAuditLog", "AdminLock", "EmailPreference", "Announcement", "AnnouncementDelivery",
    ]) {
      h[name] = require(`../../src/models/${name}`);
      await h[name].init();
    }
    h.passwordHash = await bcrypt.hash(PASSWORD, 4);
  };

  h.stop = async () => {
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
  };

  h.makeUser = async (key, fields = {}) => {
    const { generateAccessToken } = require("../../src/utils/jwt");
    const user = await h.User.create({
      firstName: key,
      lastName: "Test",
      email: `${key.toLowerCase()}@example.test`,
      password: h.passwordHash,
      ...fields,
    });
    h.users[key] = {
      id: String(user._id),
      email: user.email,
      token: generateAccessToken({ id: user._id, email: user.email, role: user.role }),
    };
    return h.users[key];
  };

  /** Active, verified and with consent, as after using Settings. */
  h.makeSubscriber = async (key, fields = {}) => {
    const user = await h.makeUser(key, { isEmailVerified: true, ...fields });
    await require("../../src/repositories/emailPreference.repository").optIn(user.id, {
      consentAt: new Date(),
      consentSource: "test",
      consentVersion: "test",
    });
    return user;
  };

  h.call = (method, path, who, body) => {
    const call = request(h.app)[method](`${API}${path}`);
    if (who) call.set("Authorization", `Bearer ${h.users[who].token}`);
    return body === undefined ? call : call.send(body);
  };
  h.get = (path, who = "admin") => h.call("get", path, who);
  h.post = (path, who = "admin", body = {}) => h.call("post", path, who, body);
  h.patch = (path, who = "admin", body = {}) => h.call("patch", path, who, body);
  h.del = (path, who = "admin") => h.call("delete", path, who);
  h.login = (email, password = PASSWORD) =>
    request(h.app).post(`${API}/auth/login`).send({ email, password });
  h.audit = (filter = {}) => h.AdminAuditLog.find(filter).sort({ _id: 1 }).lean();
  return h;
};

module.exports = { createHarness, API, PASSWORD };
