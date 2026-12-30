const { createHarness } = require("./harness");
const { test, before, after, beforeEach, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const request = require("supertest");

const h = createHarness();
let n = 0;

before(h.start);
after(h.stop);
beforeEach(async () => {
  await h.User.deleteMany({});
  await h.UserSession.deleteMany({});
  await h.AdminAuditLog.collection.deleteMany({});
  h.users = {};
  n += 1;
  await h.makeUser("admin", { role: "admin", email: `admin${n}@example.test` });
  await h.makeUser("user", { email: `user${n}@example.test` });
});

const setStatus = (who, status, reason = "Spam reports", by = "admin") =>
  h.patch(`/admin/users/${h.users[who].id}/status`, by, { status, reason });
const setRole = (who, role, by = "admin") => h.patch(`/admin/users/${h.users[who].id}/role`, by, { role });
const stored = (who) => h.User.findById(h.users[who].id).lean();

describe("blocking", () => {
  test("access tokens issued before stop working at once, in every module", async () => {
    const paths = [
      "/auth/me", "/users/profile", "/users/search?q=te", "/dashboard", "/tasks", "/habits", "/goals", "/events",
      "/notes", "/routines", "/shares/received", "/savings/years", "/savings/reminders", "/email-preferences",
    ];
    process.env.SPLIT_SETTLE_ENABLED = "true";
    paths.push("/split/groups");
    for (const path of paths) {
      assert.notEqual((await h.get(path, "user")).status, 401, `${path} before`);
    }
    assert.equal((await setStatus("user", "blocked")).status, 200);
    for (const path of paths) assert.equal((await h.get(path, "user")).status, 401, `${path} after`);
    assert.equal((await h.post("/tasks", "user", { title: "x" })).status, 401);
    delete process.env.SPLIT_SETTLE_ENABLED;
  });

  test("a blocked administrator loses the Admin Portal at once", async () => {
    await h.makeUser("other", { role: "admin", email: `other${n}@example.test` });
    assert.equal((await h.get("/admin/users", "other")).status, 200);
    assert.equal((await setStatus("other", "blocked")).status, 200);
    assert.equal((await h.get("/admin/users", "other")).status, 401);
  });

  test("ends sessions, refuses refresh and sign-in until unblocked", async () => {
    const agent = request.agent(h.app);
    const credentials = { email: h.users.user.email, password: h.PASSWORD };
    assert.equal((await agent.post(`${h.API}/auth/login`).send(credentials)).status, 200);

    const { body } = await setStatus("user", "blocked", "  Spam reports ");
    assert.equal(body.data.status, "blocked");
    assert.equal(body.data.statusReason, "Spam reports");
    assert.ok(body.data.statusChangedAt);
    assert.equal(await h.UserSession.countDocuments({ isRevoked: false }), 0);
    assert.equal((await agent.post(`${h.API}/auth/refresh`)).status, 401);
    assert.equal((await h.login(credentials.email)).status, 403);

    const unblocked = await setStatus("user", "active", undefined);
    assert.equal(unblocked.status, 200);
    assert.equal(unblocked.body.data.statusReason, "");
    assert.equal((await h.login(credentials.email)).status, 200);
  });

  test("deactivating works the same way", async () => {
    assert.equal((await setStatus("user", "inactive", "Asked to leave")).status, 200);
    assert.equal((await h.get("/auth/me", "user")).status, 401);
  });

  test("needs a reason and a real status", async () => {
    assert.equal((await setStatus("user", "blocked", "")).status, 400);
    assert.equal((await setStatus("user", "blocked", "x".repeat(301))).status, 400);
    assert.equal((await setStatus("user", "blocked", { $ne: 1 })).status, 400);
    assert.equal((await setStatus("user", "deleted")).status, 400);
    assert.equal((await setStatus("user", "active")).status, 409, "already active");
    assert.equal((await stored("user")).status, "active");
    assert.equal((await h.audit()).length, 0);
  });
});

describe("roles", () => {
  test("a new administrator gets access at once and loses it at once", async () => {
    assert.equal((await setRole("user", "admin")).status, 200);
    assert.equal((await h.get("/admin/users", "user")).status, 200);
    assert.equal((await setRole("user", "user")).status, 200);
    assert.equal((await h.get("/admin/users", "user")).status, 403);
    assert.equal((await setRole("user", "owner")).status, 400);
  });

  test("nobody changes their own role or status", async () => {
    assert.equal((await setRole("admin", "user")).status, 409);
    assert.equal((await setStatus("admin", "blocked")).status, 409);
    const { role, status } = await stored("admin");
    assert.deepEqual([role, status], ["admin", "active"]);
  });

  test("administrators removing each other at the same moment leave one", async () => {
    for (let round = 0; round < 8; round += 1) {
      await h.User.updateMany({}, { $set: { role: "admin", status: "active" } });
      const answers = await Promise.all([
        round % 2 ? setRole("user", "user", "admin") : setStatus("user", "blocked", "Test", "admin"),
        setRole("admin", "user", "user"),
      ]);
      const active = await h.User.countDocuments({ role: "admin", status: "active" });
      assert.equal(active, 1, `round ${round}: ${answers.map(({ status }) => status)}`);
      assert.equal(answers.filter(({ status }) => status === 200).length, 1);
    }
  });
});

describe("sessions", () => {
  test("are listed without tokens or addresses and revoked one by one or all", async () => {
    for (let i = 0; i < 3; i += 1) await h.login(h.users.user.email).set("User-Agent", `Device ${i}`);
    const path = `/admin/users/${h.users.user.id}/sessions`;
    const list = (await h.get(path)).body.data;
    assert.equal(list.length, 3);
    assert.deepEqual(Object.keys(list[0]).sort(), ["createdAt", "expiresAt", "id", "lastUsedAt", "userAgent"]);

    assert.equal((await h.del(`${path}/${list[0].id}`)).status, 200);
    assert.equal((await h.del(`${path}/${list[0].id}`)).status, 404);
    assert.equal((await h.get(path)).body.data.length, 2);
    assert.equal((await h.del(`/admin/users/${h.users.admin.id}/sessions/${list[1].id}`)).status, 404, "another person's");

    const all = await h.del(path);
    assert.deepEqual(all.body.data, { revoked: 2 });
    assert.equal((await h.get(path)).body.data.length, 0);
    const audit = await h.audit({ action: "user.sessions_revoked" });
    assert.deepEqual(audit.map(({ after }) => after), ["1 session", "2 sessions"]);
  });
});

test("if the audit record can't be saved, nothing changes", async (t) => {
  await h.login(h.users.user.email);
  const repository = require("../../src/repositories/adminAudit.repository");
  t.mock.method(repository, "create", async () => { throw new Error("no audit"); });
  t.mock.method(console, "error", () => {});
  assert.equal((await setStatus("user", "blocked")).status, 500);
  assert.equal((await stored("user")).status, "active");
  assert.equal(await h.UserSession.countDocuments({ isRevoked: false }), 1);
});

test("unknown users and bad ids", async () => {
  const id = new mongoose.Types.ObjectId().toHexString();
  assert.equal((await h.patch(`/admin/users/${id}/role`, "admin", { role: "admin" })).status, 404);
  assert.equal((await h.patch("/admin/users/abc/role", "admin", { role: "admin" })).status, 400);
  assert.equal((await h.del(`/admin/users/${id}/sessions`)).status, 404);
});

test("each administrator is limited to 60 changes a minute", async () => {
  const id = new mongoose.Types.ObjectId().toHexString();
  const codes = [];
  for (let i = 0; i < 61; i += 1) codes.push((await h.patch(`/admin/users/${id}/role`, "admin", { role: "user" })).status);
  assert.deepEqual([codes[59], codes[60]], [404, 429]);
  assert.equal((await h.get("/admin/users")).status, 200, "reading still works");
});
