const { createHarness } = require("./harness");
const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const h = createHarness();
const missing = new mongoose.Types.ObjectId().toHexString();

before(async () => {
  await h.start();
  await h.makeUser("admin", { role: "admin" });
  await h.makeUser("Asha", { lastName: "Rao (Dev)", refreshToken: "LEGACY", resetPasswordToken: "RESET" });
  await h.makeUser("Blocked", { status: "blocked" });
  await h.makeUser("Idle", { status: "inactive" });
  for (let i = 0; i < 27; i += 1) await h.makeUser(`Many${String(i).padStart(2, "0")}`);
});
after(h.stop);

const ROUTES = [
  ["get", "/admin/dashboard"],
  ["get", "/admin/users"],
  ["get", `/admin/users/${missing}`],
  ...["tasks", "habits", "goals", "events", "notes", "routines", "sessions", "overview", "shares", "savings", "savings/history", "split"].map((tab) => ["get", `/admin/users/${missing}/${tab}`]),
  ["post", `/admin/users/${missing}/notes/${missing}/content`],
  ["patch", `/admin/users/${missing}/status`],
  ["patch", `/admin/users/${missing}/role`],
  ["delete", `/admin/users/${missing}/sessions`],
  ["delete", `/admin/users/${missing}/sessions/${missing}`],
  ["get", "/admin/audit"],
  ["get", "/admin/announcements"],
  ["post", "/admin/announcements"],
  ["get", "/admin/announcements/sending-status"],
  ["post", "/admin/announcements/images"],
  ["get", `/admin/announcements/${missing}`],
  ["patch", `/admin/announcements/${missing}`],
  ["delete", `/admin/announcements/${missing}`],
  ["get", `/admin/announcements/${missing}/audience`],
  ["get", `/admin/announcements/${missing}/deliveries`],
  ...["preview", "test", "schedule", "unschedule", "pause", "resume", "cancel"].map((action) => ["post", `/admin/announcements/${missing}/${action}`]),
];

/** Every route the admin router really has, as "method path" with ids filled in. */
const registeredRoutes = () => {
  const collect = (router, prefix) =>
    router.stack.flatMap((layer) => {
      if (layer.route) {
        const methods = Object.keys(layer.route.methods);
        return methods.map((method) => `${method} ${prefix}${layer.route.path}`.replace(/:\w+/g, missing).replace(/\/$/, ""));
      }
      return layer.handle?.stack ? collect(layer.handle, `${prefix}/announcements`) : [];
    });
  return collect(require("../../src/routes/admin.routes"), "/admin");
};

describe("access", () => {
  test("the list below covers every admin route", () => {
    assert.deepEqual(registeredRoutes().sort(), ROUTES.map(([method, path]) => `${method} ${path}`).sort());
  });

  for (const [method, path] of ROUTES) {
    test(`${method} ${path.replaceAll(missing, ":id")}: administrators only`, async () => {
      assert.equal((await h.call(method, path, null)).status, 401);
      assert.equal((await h.call(method, path, "Asha")).status, 403);
      const { status } = await h.call(method, path, "admin");
      assert.ok(![401, 403, 500].includes(status), `admin got ${status}`);
    });
  }
});

describe("user list", () => {
  test("pages through everyone once", async () => {
    const first = await h.get("/admin/users");
    const second = await h.get("/admin/users?page=2");
    assert.equal(first.status, 200);
    assert.equal(first.body.data.length, 25);
    assert.deepEqual(first.body.pagination, { page: 1, limit: 25, total: 31, pages: 2 });
    const ids = [...first.body.data, ...second.body.data].map((user) => user._id);
    assert.equal(new Set(ids).size, 31);
  });

  test("searches names and email; special characters are ordinary text", async () => {
    const names = async (search) =>
      (await h.get(`/admin/users?search=${encodeURIComponent(search)}`)).body.data.map((user) => user.firstName);
    assert.deepEqual(await names("asha rao"), ["Asha"]);
    assert.deepEqual(await names("(dev)"), ["Asha"]);
    assert.deepEqual(await names("ASHA@EXAMPLE"), ["Asha"]);
    assert.deepEqual(await names(".*"), []);
    assert.deepEqual(await names("("), ["Asha"]);
  });

  test("filters by role and by every status", async () => {
    const total = async (query) => (await h.get(`/admin/users?${query}`)).body.pagination.total;
    assert.equal(await total("role=admin"), 1);
    assert.equal(await total("status=blocked"), 1);
    assert.equal(await total("status=inactive"), 1);
    assert.equal(await total("status=active"), 29);
    assert.equal(await total("role=all&status=all"), 31);
  });

  test("sorts by name", async () => {
    const { data } = (await h.get("/admin/users?sort=name&limit=2")).body;
    assert.deepEqual(data.map((user) => user.firstName), ["admin", "Asha"]);
  });

  for (const query of ["role=owner", "status=gone", "sort=password", "page=0", "page=x", "limit=101", "search=a&search=b", `search=${"a".repeat(101)}`]) {
    test(`refuses ${query.slice(0, 30)}`, async () => {
      assert.equal((await h.get(`/admin/users?${query}`)).status, 400);
    });
  }
});

describe("one user", () => {
  test("has only fields meant to be seen", async () => {
    const { body } = await h.get(`/admin/users/${h.users.Asha.id}`);
    assert.deepEqual(Object.keys(body.data).sort(), [
      "_id", "avatar", "createdAt", "email", "emailSuppressed", "firstName", "isEmailVerified", "lastName",
      "productUpdates", "role", "status", "statusChangedAt", "statusReason", "updatedAt",
    ]);
  });

  test("no admin answer or own profile contains a secret", async () => {
    const answers = [
      await h.get("/admin/users?limit=100"),
      await h.get(`/admin/users/${h.users.Asha.id}`),
      await h.get("/users/profile", "Asha"),
    ];
    for (const { status, text } of answers) {
      assert.equal(status, 200);
      assert.doesNotMatch(text, /LEGACY|RESET|refreshToken|"password"|\$2[aby]\$/);
    }
  });

  for (const path of ["", "/tasks", "/habits", "/goals", "/events", "/notes", "/routines", "/sessions", "/overview", "/shares", "/savings", "/savings/history", "/split"]) {
    test(`${path || "profile"}: 400 for a bad id, 404 for an unknown user`, async () => {
      assert.equal((await h.get(`/admin/users/abc${path}`)).status, 400);
      assert.equal((await h.get(`/admin/users/${missing}${path}`)).status, 404);
    });
  }
});

test("dashboard counts, registrations of 30 days and six months", async () => {
  const day = 24 * 60 * 60 * 1000;
  const at = (days) => new Date(Date.now() - days * day);
  // timestamps are immutable through Mongoose
  await h.User.collection.updateOne({ email: "many00@example.test" }, { $set: { createdAt: at(40) } });
  await h.User.collection.updateOne({ email: "many01@example.test" }, { $set: { createdAt: at(400) } });

  const { data } = (await h.get("/admin/dashboard")).body;
  assert.equal(data.totalUsers, 31);
  assert.equal(data.activeUsers, 29);
  assert.equal(data.blockedUsers, 1);
  assert.equal(data.admins, 1);
  assert.deepEqual(data.registrations.last30Days, 29);
  assert.deepEqual(data.registrations.previous30Days, 1);
  assert.equal(data.registrations.months.length, 6);
  assert.equal(data.registrations.months.reduce((sum, { count }) => sum + count, 0), 30);
});

test("registration months follow India's calendar", () => {
  const { lastMonths } = require("../../src/services/admin.service");
  // 31 December 19:00 UTC is already 1 January in India
  assert.deepEqual(lastMonths(new Date("2026-12-31T19:00:00Z"), 3).map(({ month }) => month), ["2027-01", "2026-12", "2026-11"]);
  assert.equal(lastMonths(new Date("2026-12-31T19:00:00Z"), 1)[0].from.toISOString(), "2026-12-31T18:30:00.000Z");
});
