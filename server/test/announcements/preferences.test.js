const { createHarness } = require("../admin/harness");
const { test, before, after, beforeEach, describe } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const mail = require("../../src/config/mail");
const h = createHarness();
let sent = [];
let failure = null;
mail.sendEmail = async (message) => {
  if (failure) throw failure;
  sent.push(message);
  return { id: `email-${sent.length}` };
};

let n = 0;
before(h.start);
after(h.stop);
beforeEach(async () => {
  n += 1;
  sent = [];
  failure = null;
  await h.makeUser("asha", { email: `asha${n}@example.test` });
});

const get = () => h.get("/email-preferences", "asha");
const update = (body) => h.patch("/email-preferences", "asha", body);
const sendCode = () => h.post("/email-preferences/code", "asha");
const confirm = (code) => h.post("/email-preferences/confirm", "asha", { code });
const stored = () => h.EmailPreference.findOne({ user: h.users.asha.id }).select("+unsubscribeToken").lean();
const codeIn = (message) => message.text.match(/\b\d{6}\b/)[0];

test("off by default, for new and existing accounts", async () => {
  const { data } = (await get()).body;
  assert.deepEqual(data, { productUpdates: false, email: h.users.asha.email, emailVerified: false, suppressed: false });
  assert.equal(await stored(), null, "looking doesn't create anything");
});

test("consent is stored with when, where and which wording", async () => {
  assert.equal((await update({ productUpdates: true })).body.data.productUpdates, true);
  const first = await stored();
  assert.ok(first.consentAt && first.consentSource === "settings" && first.consentVersion);
  assert.match(first.unsubscribeToken, /^[\w-]{43}$/);

  await update({ productUpdates: false });
  assert.ok((await stored()).unsubscribedAt);
  await update({ productUpdates: true });
  const again = await stored();
  assert.equal(again.unsubscribedAt, null);
  assert.equal(again.unsubscribeToken, first.unsubscribeToken, "links in old emails keep working");
});

test("only true or false, and nobody else's setting", async () => {
  for (const productUpdates of ["true", 1, null, undefined, { $ne: false }]) {
    assert.equal((await update({ productUpdates })).status, 400);
  }
  await h.makeUser("ravi", { email: `ravi${n}@example.test` });
  await update({ productUpdates: true, user: h.users.ravi.id });
  assert.equal(await h.EmailPreference.countDocuments({ user: h.users.ravi.id }), 0);
  assert.equal((await h.call("get", "/email-preferences", null)).status, 401);
});

describe("confirming the email", () => {
  test("the emailed code verifies the address, once", async () => {
    assert.equal((await sendCode()).status, 200);
    assert.equal(sent[0].to, h.users.asha.email);
    const code = codeIn(sent[0]);
    assert.equal((await confirm(code)).body.data.emailVerified, true);
    assert.equal((await h.User.findById(h.users.asha.id)).isEmailVerified, true);
    assert.equal((await confirm(code)).status, 400);
    await sendCode();
    assert.equal(sent.length, 1, "nothing is sent to a verified address");
  });

  test("five wrong tries end the code", async () => {
    await sendCode();
    const code = codeIn(sent[0]);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i += 1) assert.equal((await confirm(wrong)).status, 400);
    assert.equal((await confirm(code)).status, 400);
    assert.equal((await h.User.findById(h.users.asha.id)).isEmailVerified, false);
  });

  test("an expired code and one for an old address don't work", async () => {
    await sendCode();
    const code = codeIn(sent[0]);
    await h.EmailPreference.updateOne({ user: h.users.asha.id }, { "confirmation.expiresAt": new Date(0) });
    assert.equal((await confirm(code)).status, 400);
    await h.EmailPreference.updateOne({ user: h.users.asha.id }, { "confirmation.expiresAt": new Date(Date.now() + 1e5) });
    await h.User.updateOne({ _id: h.users.asha.id }, { email: `new${n}@example.test` });
    assert.equal((await confirm(code)).status, 400);
  });

  test("one code a minute; a failed email can be retried at once", async () => {
    failure = Object.assign(new Error("down"), { code: "ECONNREFUSED" });
    const { error } = console;
    console.error = () => {};
    const down = await sendCode();
    console.error = error;
    assert.equal(down.status, 503);
    assert.match(down.body.message, /couldn't send/);
    failure = null;
    assert.equal((await sendCode()).status, 200);
    assert.equal((await sendCode()).status, 429);
    assert.equal(sent.length, 1);
  });

  test("codes are never stored readable", async () => {
    await sendCode();
    assert.ok(!JSON.stringify(await stored()).includes(codeIn(sent[0])));
  });
});

describe("unsubscribing", () => {
  const link = async () => `/announcements/unsubscribe/${(await stored()).unsubscribeToken}`;

  test("opening the link only leads to the page", async () => {
    await update({ productUpdates: true });
    const { unsubscribeToken } = await stored();
    const answer = await h.call("get", await link(), null);
    assert.equal(answer.status, 302);
    assert.equal(answer.headers.location, `http://localhost:5173/unsubscribe#${unsubscribeToken}`);
    assert.equal((await stored()).productUpdates, true);
  });

  test("one click from a mail app, without signing in, and again", async () => {
    await update({ productUpdates: true });
    for (let i = 0; i < 2; i += 1) {
      const answer = await request(h.app).post(`${h.API}${await link()}`).type("form").send("List-Unsubscribe=One-Click");
      assert.equal(answer.status, 200);
      assert.equal((await stored()).productUpdates, false);
    }
  });

  test("an unknown link gets the same answer", async () => {
    for (const token of ["x", "a".repeat(43)]) {
      const answer = await h.call("post", `/announcements/unsubscribe/${token}`, null);
      assert.deepEqual([answer.status, answer.body], [200, { success: true }]);
    }
  });

  test("Savings reminders and email verification stay as they were", async () => {
    await h.User.updateOne({ _id: h.users.asha.id }, { isEmailVerified: true });
    await h.patch("/savings/reminders", "asha", { enabled: true });
    await update({ productUpdates: true });
    await h.call("post", await link(), null);
    const reminders = (await h.get("/savings/reminders", "asha")).body.data;
    assert.deepEqual([reminders.enabled, reminders.emailVerified], [true, true]);
  });

  test("the link's token isn't written to the request log", () => {
    const { redactUrl } = require("../../src/utils/redactUrl");
    assert.equal(redactUrl("/api/v1/announcements/unsubscribe/abc?x=1"), "/api/v1/announcements/unsubscribe/[redacted]?x=1");
  });
});
