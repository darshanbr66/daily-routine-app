const { createHarness } = require("./harness");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const h = createHarness();

before(async () => {
  await h.start();
  await h.makeUser("admin", { role: "admin" });
  await h.makeUser("second", { role: "admin" });
  await h.makeUser("user");
  await h.patch(`/admin/users/${h.users.user.id}/status`, "admin", { status: "blocked", reason: "Spam" });
  await h.patch(`/admin/users/${h.users.user.id}/status`, "second", { status: "active" });
  await h.patch(`/admin/users/${h.users.user.id}/role`, "second", { role: "admin" });
});
after(h.stop);

test("shows who did what to whom, newest first", async () => {
  const { data, pagination } = (await h.get("/admin/audit")).body;
  assert.equal(pagination.total, 3);
  assert.deepEqual(data.map(({ action }) => action), ["user.role", "user.status", "user.status"]);
  const blocked = data[2];
  assert.equal(blocked.actor.email, "admin@example.test");
  assert.equal(blocked.user.name, "user Test");
  assert.deepEqual([blocked.before, blocked.after, blocked.reason], ["active", "blocked", "Spam"]);
});

test("filters by action, administrator and date", async () => {
  const total = async (query) => (await h.get(`/admin/audit?${query}`)).body.pagination?.total;
  assert.equal(await total("action=user.role"), 1);
  assert.equal(await total(`actor=${h.users.second.id}`), 2);
  assert.equal(await total("to=2020-01-01"), 0);
  assert.equal(await total("from=2020-01-01"), 3);
  assert.equal(await total("limit=1"), 3);
  for (const query of ["action=x", "actor=abc", "from=never"]) {
    assert.equal((await h.get(`/admin/audit?${query}`)).status, 400, query);
  }
});

test("records can't be changed or deleted", async () => {
  const record = await h.AdminAuditLog.findOne();
  const filter = { _id: record._id };
  record.reason = "edited";
  await assert.rejects(record.save(), /cannot be changed/);
  await assert.rejects(h.AdminAuditLog.updateOne(filter, { reason: "x" }), /cannot be changed/);
  await assert.rejects(h.AdminAuditLog.deleteOne(filter), /cannot be changed/);
  await assert.rejects(h.AdminAuditLog.deleteMany({}), /cannot be changed/);
  // The one filter Notes allows for its own history matches nothing here
  await h.AdminAuditLog.deleteMany({ note: String(record._id) }).catch(() => {});
  assert.equal(await h.AdminAuditLog.countDocuments(), 3);
});
