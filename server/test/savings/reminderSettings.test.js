/** Reminder settings and email confirmation, through the real app. */
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const { createHarness, base } = require("./harness");
const mail = require("../../src/config/mail");
const { addDays, indiaNow } = require("../../src/services/savings/challenge");

const h = createHarness();
let n = 0;
const newUser = async () => {
  const key = `settings${(n += 1)}`;
  await h.makeUser(key);
  return key;
};
const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
};

let outbox;
before(() => h.start());
after(() => h.stop());
beforeEach(() => {
  outbox = [];
  mail.sendEmail = async (message) => outbox.push(message);
});
const lastCode = () => /\d{6}/.exec(outbox.at(-1).text)[0];
/** As if the last code had been sent two minutes ago. */
const passCooldown = (who) =>
  h.Preference.updateOne({ user: h.users[who].id }, { "confirmation.sentAt": new Date(Date.now() - 120_000) });

test("every reminder route needs a signed-in user", async () => {
  for (const [method, path] of [
    ["get", "/reminders"], ["patch", "/reminders"], ["post", "/reminders/email-code"], ["post", "/reminders/email-code/confirm"],
  ]) {
    ok(await request(h.app)[method](base + path), 401);
  }
});

test("off by default at 09:00 IST; reading stores nothing", async () => {
  const a = await newUser();
  assert.deepEqual(ok(await h.reminders(a)), {
    enabled: false, time: "09:00", timeZone: "Asia/Kolkata", year: null, pausedUntil: null,
    email: `${a}@example.test`, emailVerified: false,
  });
  assert.equal(await h.Preference.countDocuments({ user: h.users[a].id }), 0);
});

test("settings are saved per user, and only the fields sent change", async () => {
  const [a, b] = [await newUser(), await newUser()];
  ok(await h.setReminders(a, { enabled: true, time: "20:35", year: 2028 }));
  ok(await h.setReminders(a, { time: "07:00" }));
  const saved = ok(await h.reminders(a));
  assert.deepEqual([saved.enabled, saved.time, saved.year], [true, "07:00", 2028]);
  assert.equal(ok(await h.setReminders(a, { year: null })).year, null);
  assert.equal(ok(await h.reminders(b)).enabled, false);
});

test("pausing sets the date reminders start again; 0 resumes", async () => {
  const a = await newUser();
  const today = indiaNow().date;
  assert.equal(ok(await h.setReminders(a, { pauseDays: 7 })).pausedUntil, addDays(today, 7));
  assert.equal(ok(await h.setReminders(a, { pauseDays: 0 })).pausedUntil, null);
  await h.Preference.updateOne({ user: h.users[a].id }, { pausedUntil: today });
  assert.equal(ok(await h.reminders(a)).pausedUntil, null, "a pause that ended isn't shown");
});

test("invalid settings are refused, including a recipient or another user", async () => {
  const [a, b] = [await newUser(), await newUser()];
  for (const body of [
    {}, [], { enabled: "yes" }, { time: "9:00" }, { time: "24:00" }, { time: "09:03" }, { year: 2026 }, { year: 2101 },
    { year: "2027" }, { pauseDays: -1 }, { pauseDays: 91 }, { enabled: true, email: "other@example.test" },
    { enabled: true, user: h.users[b].id }, { emailVerified: true }, { constructor: true },
  ]) {
    ok(await h.setReminders(a, body), 400);
  }
  assert.equal(await h.Preference.countDocuments({ user: { $in: [h.users[a].id, h.users[b].id] } }), 0);
});

test("the code goes to the account's own address and confirms it once", async () => {
  const a = await newUser();
  ok(await h.sendCode(a));
  assert.deepEqual(outbox.map((m) => m.to), [`${a}@example.test`]);
  const code = lastCode();

  const { confirmation } = await h.Preference.findOne({ user: h.users[a].id }).lean();
  assert.ok(!JSON.stringify(confirmation).includes(code), "only a hash is stored");

  ok(await h.sendCode(a), 429);
  assert.equal(outbox.length, 1);

  assert.equal(ok(await h.confirmCode(a, code)).emailVerified, true);
  assert.equal((await h.User.findById(h.users[a].id)).isEmailVerified, true);
  ok(await h.confirmCode(a, code), 400);
  ok(await h.sendCode(a));
  assert.equal(outbox.length, 1, "nothing to send once confirmed");
});

test("wrong, expired, exhausted and other users' codes don't confirm", async () => {
  const [a, b] = [await newUser(), await newUser()];
  ok(await h.confirmCode(a, "123456"), 400);
  ok(await h.confirmCode(a, { $ne: null }), 400);

  ok(await h.sendCode(a));
  let code = lastCode();
  ok(await h.sendCode(b));
  if (lastCode() !== code) ok(await h.confirmCode(b, code), 400);

  const wrong = code === "000000" ? "000001" : "000000";
  for (let i = 0; i < 5; i += 1) ok(await h.confirmCode(a, wrong), 400);
  ok(await h.confirmCode(a, code), 400);

  await passCooldown(a);
  ok(await h.sendCode(a));
  code = lastCode();
  await h.Preference.updateOne({ user: h.users[a].id }, { "confirmation.expiresAt": new Date(Date.now() - 1) });
  ok(await h.confirmCode(a, code), 400);

  await passCooldown(a);
  ok(await h.sendCode(a));
  await h.User.updateOne({ _id: h.users[a].id }, { email: "changed@example.test" });
  ok(await h.confirmCode(a, lastCode()), 400);
  assert.equal((await h.User.findById(h.users[a].id)).isEmailVerified, false);
});

test("an account email holding several addresses gets no code", async () => {
  const a = await newUser();
  for (const email of ["victim@example.test, me@example.test", "victim@example.test;me@example.test", "me@example.test <victim@example.test>"]) {
    await h.User.updateOne({ _id: h.users[a].id }, { email });
    ok(await h.sendCode(a), 400);
  }
  assert.equal(outbox.length, 0);
});

test("a code that couldn't be sent can be asked for again at once; five an hour", async () => {
  const a = await newUser();
  mail.sendEmail = async () => { throw new Error("offline"); };
  ok(await h.sendCode(a), 503);
  mail.sendEmail = async (message) => outbox.push(message);
  ok(await h.sendCode(a));
  for (let i = 0; i < 3; i += 1) {
    await passCooldown(a);
    ok(await h.sendCode(a));
  }
  await passCooldown(a);
  ok(await h.sendCode(a), 429);
});
