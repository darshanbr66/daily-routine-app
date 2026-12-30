const { createHarness } = require("./admin/harness");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const h = createHarness();
before(async () => {
  await h.start();
  await h.makeUser("asha");
});
after(h.stop);

const change = (body) => h.patch("/users/change-password", "asha", body);

test("changes the signed-in user's password", async () => {
  assert.equal((await change({ currentPassword: h.PASSWORD, newPassword: "NewPassword1!" })).status, 200);
  assert.equal((await h.login("asha@example.test", h.PASSWORD)).status, 401);
  assert.equal((await h.login("asha@example.test", "NewPassword1!")).status, 200);
});

test("says what is wrong instead of failing", async () => {
  const wrong = await change({ currentPassword: "nope", newPassword: "Another1!" });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.message, "Current password is incorrect");
  const short = await change({ currentPassword: "NewPassword1!", newPassword: "short" });
  assert.equal(short.status, 400);
  assert.match(short.body.message, /at least 8 characters/);
  assert.equal((await change({})).status, 400);
  assert.equal((await h.login("asha@example.test", "NewPassword1!")).status, 200);
});
