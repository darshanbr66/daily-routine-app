const { createHarness } = require("./admin/harness");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const { LOGIN_FAILURES_PER_ACCOUNT, REFRESHES_PER_SESSION } = require("../src/middleware/authRateLimit");

const h = createHarness();
before(async () => {
  await h.start();
  await h.makeUser("asha");
  await h.makeUser("ravi");
});
after(h.stop);

test("an account locks after 10 wrong passwords, others don't", async () => {
  for (let i = 0; i < LOGIN_FAILURES_PER_ACCOUNT; i += 1) {
    assert.equal((await h.login("asha@example.test", `wrong${i}`)).status, 401);
  }
  const locked = await h.login(" ASHA@example.test ");
  assert.equal(locked.status, 429, "even with the right password");
  assert.equal(locked.body.code, "RATE_LIMITED");
  assert.equal((await h.login("ravi@example.test")).status, 200);
});

test("an address without an account behaves the same", async () => {
  const codes = [];
  for (let i = 0; i <= LOGIN_FAILURES_PER_ACCOUNT; i += 1) codes.push((await h.login("nobody@example.test", "x")).status);
  assert.deepEqual(codes, [...Array(LOGIN_FAILURES_PER_ACCOUNT).fill(401), 429]);
});

test("successful sign-ins don't count", async () => {
  for (let i = 0; i < LOGIN_FAILURES_PER_ACCOUNT + 5; i += 1) {
    assert.equal((await h.login("ravi@example.test")).status, 200);
  }
});

test("refresh is limited per session", async () => {
  const codes = new Set();
  for (let i = 0; i < REFRESHES_PER_SESSION; i += 1) {
    codes.add((await request(h.app).post(`${h.API}/auth/refresh`).set("Cookie", "refreshToken=copied")).status);
  }
  assert.deepEqual([...codes], [401]);
  assert.equal((await request(h.app).post(`${h.API}/auth/refresh`).set("Cookie", "refreshToken=copied")).status, 429);
  assert.equal((await request(h.app).post(`${h.API}/auth/refresh`).set("Cookie", "refreshToken=another")).status, 401);
});

test("registration is checked on the server", async () => {
  const register = (body) => request(h.app).post(`${h.API}/auth/register`).send(body);
  const good = { firstName: "New", lastName: "Person", email: "new@example.test", password: "12345678" };
  for (const change of [
    { password: "1234567" }, { password: undefined }, { password: { $ne: 1 } }, { password: 12345678 },
    { firstName: "  " }, { firstName: undefined }, { firstName: ["a"] }, { lastName: {} }, { firstName: "a".repeat(101) },
  ]) {
    const answer = await register({ ...good, ...change });
    assert.equal(answer.status, 400, JSON.stringify(change));
  }
  assert.equal(await h.User.countDocuments({ email: good.email }), 0);
  assert.equal((await register({ ...good, role: "admin", status: "active", isEmailVerified: true })).status, 201);
  const user = await h.User.findOne({ email: good.email }).lean();
  assert.deepEqual([user.role, user.isEmailVerified], ["user", false]);
});

test("a sign-in without a password is a bad request, not an error", async () => {
  assert.equal((await request(h.app).post(`${h.API}/auth/login`).send({ email: "ravi@example.test" })).status, 400);
  assert.equal((await request(h.app).post(`${h.API}/auth/login`).send({ email: { $gt: "" }, password: "x" })).status, 401);
});
