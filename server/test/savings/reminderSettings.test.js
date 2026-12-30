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
  const again = await h.sendCode(a);
  assert.equal(ok(again).emailVerified, true);
  assert.equal(again.body.message, "Email already confirmed");
  assert.equal(outbox.length, 1, "nothing to send once confirmed");
});

const ticketOf = (html) => /href="[^"]*\/copy-code#([A-Za-z0-9_-]{43})"/.exec(html)[1];

test("Copy Code: a link with a ticket, never the code, and no script", async () => {
  const a = await newUser();
  ok(await h.sendCode(a));
  const { html } = outbox[0];
  const code = lastCode();
  const links = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(links.length, 1);
  assert.match(links[0], /^http:\/\/localhost:5173\/copy-code#[A-Za-z0-9_-]{43}$/);
  assert.ok(!links[0].includes(code));
  assert.match(html, />Copy Code</);
  assert.ok(html.includes(`>${code}<`), "the code itself is still in the email");
  assert.doesNotMatch(html, /<script|onclick|javascript:/i);

  const ticket = ticketOf(html);
  const res = await h.viewCode({ ticket });
  assert.deepEqual(ok(res), { code });
  assert.equal(res.headers["cache-control"], "no-store");
  const stored = JSON.stringify(await h.Preference.findOne({ user: h.users[a].id }).lean());
  assert.ok(!stored.includes(ticket) && !stored.includes(`"${code}"`), "neither is stored readable");
  assert.equal((await h.User.findById(h.users[a].id)).isEmailVerified, false, "looking confirms nothing");
});

test("Copy Code stops working once the code is used, expired, replaced or out of tries", async () => {
  const gone = async (ticket) => ok(await h.viewCode({ ticket }), 404);
  const a = await newUser();
  ok(await h.sendCode(a));
  const first = ticketOf(outbox.at(-1).html);
  await passCooldown(a);
  ok(await h.sendCode(a));
  await gone(first);

  const second = ticketOf(outbox.at(-1).html);
  await h.Preference.updateOne({ user: h.users[a].id }, { "confirmation.attempts": 5 });
  await gone(second);
  await h.Preference.updateOne({ user: h.users[a].id }, { "confirmation.attempts": 0, "confirmation.expiresAt": new Date(Date.now() - 1) });
  await gone(second);
  await h.Preference.updateOne({ user: h.users[a].id }, { "confirmation.expiresAt": new Date(Date.now() + 60_000) });
  const { code } = ok(await h.viewCode({ ticket: second }));
  ok(await h.confirmCode(a, code));
  await gone(second);
  await gone("A".repeat(43));
});

test("Copy Code refuses anything that isn't a ticket, and logs neither ticket nor code", async () => {
  for (const body of [{}, { ticket: "" }, { ticket: { $ne: null } }, { ticket: "A".repeat(42) }, { ticket: "A".repeat(42) + "$" }]) {
    ok(await h.viewCode(body), 400);
  }
  const a = await newUser();
  const logged = [];
  const originals = [console.log, console.error, process.stdout.write];
  console.log = console.error = (...args) => logged.push(args.join(" "));
  process.stdout.write = function write(chunk, ...rest) { logged.push(String(chunk)); return originals[2].call(this, chunk, ...rest); };
  try {
    ok(await h.sendCode(a));
    ok(await h.viewCode({ ticket: ticketOf(outbox[0].html) }));
  } finally {
    [console.log, console.error, process.stdout.write] = originals;
  }
  const text = logged.join("\n");
  assert.match(text, /email-code\/view/);
  assert.ok(!text.includes(lastCode()) && !text.includes(ticketOf(outbox[0].html)));
});

test("without a valid CLIENT_URL the email has the code but no button", async () => {
  const saved = process.env.CLIENT_URL;
  process.env.CLIENT_URL = "";
  try {
    ok(await h.sendCode(await newUser()));
  } finally {
    process.env.CLIENT_URL = saved;
  }
  assert.doesNotMatch(outbox[0].html, /href=|Copy Code/);
  assert.match(outbox[0].html, />\d{6}</);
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

test("a refused email says so, keeps the settings and leaks nothing", async () => {
  const a = await newUser();
  ok(await h.setReminders(a, { enabled: true, time: "20:35", year: 2028 }));
  mail.sendEmail = async () => {
    throw Object.assign(new Error(`secret-detail for ${a}@example.test`), { code: "validation_error", responseCode: 401 });
  };
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args);
  let res;
  try {
    res = await h.sendCode(a);
  } finally {
    console.error = original;
  }
  ok(res, 503);
  assert.equal(res.body.success, false);
  assert.match(res.body.message, /couldn't send the confirmation email/);
  assert.doesNotMatch(JSON.stringify(res.body), /validation_error|401|secret-detail/);
  assert.deepEqual(logged[0][1], { code: "validation_error", responseCode: 401, message: "secret-detail for <email>" });
  assert.ok(!logged.flat().some((v) => String(v?.message ?? v).includes(`${a}@example.test`)));

  const saved = ok(await h.reminders(a));
  assert.deepEqual([saved.enabled, saved.time, saved.year, saved.emailVerified], [true, "20:35", 2028, false]);
});

test("unexpected errors stay generic", async () => {
  const a = await newUser();
  const original = [h.Preference.findOneAndUpdate, console.error];
  h.Preference.findOneAndUpdate = () => { throw new Error("internal detail"); };
  console.error = () => {};
  try {
    const res = await h.setReminders(a, { enabled: true });
    ok(res, 500);
    assert.equal(res.body.message, "Something went wrong. Please try again.");
  } finally {
    [h.Preference.findOneAndUpdate, console.error] = original;
  }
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
