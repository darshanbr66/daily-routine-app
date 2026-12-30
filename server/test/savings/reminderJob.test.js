/** The reminder job: who is reminded, about which day, and only once. */
const fs = require("node:fs");
const path = require("node:path");
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const { createHarness } = require("./harness");
const { startFakeResend, KEY } = require("../helpers/fakeResend");
const mail = require("../../src/config/mail");
const { runReminders, outcomeOf, MAX_ATTEMPTS, CLAIM_MS } = require("../../src/services/savings/reminderJob");
const { reminderEmail, savingsUrl } = require("../../src/services/savings/reminderEmail");

const h = createHarness();
let outbox;
let n = 0;

before(() => h.start());
after(() => h.stop());
beforeEach(async () => {
  await Promise.all([h.Preference, h.Reminder, h.Entry].map((model) => model.collection.deleteMany({})));
  process.env.CLIENT_URL = "https://app.example.test";
  outbox = [];
  mail.sendEmail = async (message) => { outbox.push(message); };
});

/** A confirmed user with reminders on at 09:00, unless told otherwise. */
const newUser = async (settings = {}, account = {}) => {
  const key = `job${(n += 1)}`;
  await h.makeUser(key);
  await h.User.updateOne({ _id: h.users[key].id }, { isEmailVerified: true, ...account });
  await h.Preference.create({ user: h.users[key].id, enabled: true, ...settings });
  return key;
};
const ist = (text) => new Date(`${text.replace(" ", "T")}:00+05:30`);
const run = (at, options) => runReminders({ clock: () => ist(at), ...options });
const save = async (who, year, days) => {
  for (const day of days) assert.equal((await h.put(who, year, day, { saved: true })).status, 200);
};
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const records = (who) => h.Reminder.find({ user: h.users[who].id }).lean();
const mailError = (props, message = "refused") => Object.assign(new Error(message), props);

/* Which day */

test("days 1-4 saved ahead: day 5 is reminded, with its own date and amount", async () => {
  const a = await newUser();
  await save(a, 2027, range(1, 4));
  assert.equal((await run("2027-01-05 09:00")).sent, 1);
  assert.equal(outbox[0].to, `${a}@example.test`);
  assert.equal(outbox[0].subject, "Your Savings Reminder – Day 5");
  assert.match(outbox[0].text, /2027\nDay 5\nAmount: 5\n05-01-2027/);
  const [record] = await records(a);
  assert.deepEqual(
    [record.challenge, record.day, record.date, record.status, record.attempts, record.scheduledFor.toISOString()],
    ["daily-savings-2027", 5, "2027-01-05", "sent", 1, "2027-01-05T03:30:00.000Z"]
  );
  assert.ok(record.sentAt);
});

test("days 1-55 saved: day 56 is reminded; a complete day 56 is not", async () => {
  const [a, b] = [await newUser(), await newUser()];
  await save(a, 2027, range(1, 55));
  await save(b, 2027, [56]);
  await run("2027-02-25 09:00");
  assert.deepEqual(outbox.map((m) => [m.to, m.subject]), [[`${a}@example.test`, "Your Savings Reminder – Day 56"]]);
});

test("future days marked as saved don't hide today's entry", async () => {
  const a = await newUser();
  await save(a, 2027, [57, 58]);
  assert.equal((await run("2027-02-25 09:00")).sent, 1);
  assert.match(outbox[0].subject, /Day 56/);
});

test("a day saved ahead is quiet, and an earlier missed day isn't brought up", async () => {
  const a = await newUser();
  await save(a, 2027, [56]); // 55 was missed
  assert.equal((await run("2027-02-25 09:00")).sent, 0);
});

test("Extra Savings count only once they fill the day", async () => {
  const a = await newUser();
  assert.equal((await h.deposit(a, 500)).status, 201);
  assert.equal((await run("2027-02-24 09:00")).sent, 1, "unallocated money is not challenge savings");

  assert.equal((await h.allocate(a, 2027, 56, 20)).status, 201);
  assert.equal((await run("2027-02-25 09:00")).sent, 1);
  assert.match(outbox[1].text, /Amount: 56\n25-02-2027\n20 already added, 36 to go/);

  assert.equal((await h.allocate(a, 2027, 57, 57)).status, 201);
  assert.equal((await run("2027-02-26 09:00")).sent, 0);
});

test("additional amounts never complete a day, and never reopen one", async () => {
  const [a, b] = [await newUser(), await newUser()];
  for (const who of [a, b]) {
    await save(who, 2027, [56]);
    assert.equal((await h.add(who, 2027, 56, 1000)).status, 201);
  }
  // b's target is taken back; the additional 1000 stays, but isn't the target
  assert.equal((await h.put(b, 2027, 56, { saved: false })).status, 200);
  await run("2027-02-25 09:00");
  assert.deepEqual(outbox.map((m) => m.to), [`${b}@example.test`]);
  assert.match(outbox[0].text, /Day 56\nAmount: 56\n25-02-2027/);
  assert.doesNotMatch(outbox[0].text, /already added/);
});

test("leap-year day 366 and the days around a year's start and end, in India", async () => {
  await newUser();
  assert.equal((await run("2026-12-31 23:55")).due, 0);
  assert.equal((await run("2027-01-01 08:55")).due, 0);
  await run("2027-01-01 09:00");
  await run("2027-12-31 09:00");
  await run("2028-02-29 09:00");
  await run("2028-12-31 09:00");
  await run("2100-12-31 09:00");
  assert.equal((await run("2101-01-01 09:00")).due, 0);
  assert.deepEqual(outbox.map((m) => /Day (\d+)/.exec(m.subject)[1]), ["1", "365", "60", "366", "365"]);
  assert.match(outbox[3].text, /2028\nDay 366\nAmount: 366\n31-12-2028/);
  assert.match(outbox[0].text, /Every savings goal starts/, "no claim of progress before there is any");
});

test("a chosen challenge year is reminded only during that year", async () => {
  const a = await newUser({ year: 2028 });
  await save(a, 2027, [1]);
  assert.equal((await run("2027-12-31 09:00")).due, 0);
  assert.equal((await run("2028-01-01 09:00")).sent, 1);
  assert.match(outbox[0].text, /savings\?year=2028/);
  assert.equal((await run("2029-01-01 09:00")).due, 0);
});

/* A chosen start date */

/** Like newUser, with a start date (null: none chosen). */
const startingOn = async (start, settings) => {
  const who = await newUser(settings);
  await h.Plan.deleteMany({ user: h.users[who].id });
  if (start) assert.equal((await h.setStart(who, { startDate: start })).status, 200);
  return who;
};

test("the day number and amount count from the user's own start date", async () => {
  const [a, b] = [await startingOn("2027-01-20"), await startingOn("2027-01-01")];
  await run("2027-01-19 09:00");
  assert.deepEqual(outbox.splice(0).map((m) => m.to), [`${b}@example.test`], "not before it starts");
  await run("2027-01-23 09:00");
  const subject = (who) => outbox.find((m) => m.to === `${who}@example.test`);
  assert.match(subject(a).text, /Day 4\nAmount: 4\n23-01-2027/);
  assert.match(subject(b).text, /Day 23\nAmount: 23\n23-01-2027/);

  outbox.length = 0;
  await save(a, 2028, [3]);
  assert.equal((await run("2028-01-03 09:00")).sent, 1, "a's 3 January 2028 is saved, b's isn't");
  assert.equal(outbox[0].to, `${b}@example.test`);
});

test("one chosen challenge year is reminded until 31 December", async () => {
  const a = await startingOn("2027-01-20", { year: 2027 });
  assert.equal((await run("2027-12-31 09:00")).sent, 1);
  assert.match(outbox[0].text, /Day 346\nAmount: 346\n31-12-2027/);
  assert.match(outbox[0].text, /savings\?year=2027/);
  assert.equal((await run("2028-01-01 09:00")).due, 0);
  assert.equal((await records(a))[0].challenge, "daily-savings-2027-01-20");
});

test("changing the start date: still one email that day, and none missing afterwards", async () => {
  const a = await startingOn("2027-01-01");
  for (const day of ["10", "11", "12"]) await run(`2027-01-${day} 09:00`);
  assert.equal((await h.setStart(a, { startDate: "2027-01-03" })).status, 200);
  assert.equal((await run("2027-01-12 10:00")).due, 0);
  // Day 11 again, but another date
  assert.equal((await run("2027-01-13 09:00")).sent, 1);
  assert.match(outbox.at(-1).subject, /Day 11/);
});

test("someone who hasn't chosen a start date is reminded as before", async () => {
  await startingOn(null);
  await run("2027-02-25 09:00");
  assert.match(outbox[0].subject, /Day 56/);
});

/* Settings */

test("each user's own time, pause and on/off are respected", async () => {
  const early = await newUser({ time: "06:30" });
  const late = await newUser({ time: "21:00" });
  await newUser({ enabled: false });
  const paused = await newUser({ pausedUntil: "2027-03-02" });
  const recipients = () => outbox.splice(0).map((m) => m.to).sort();

  await run("2027-03-01 06:25");
  assert.deepEqual(recipients(), []);
  await run("2027-03-01 06:30");
  assert.deepEqual(recipients(), [`${early}@example.test`]);
  await run("2027-03-01 21:05");
  assert.deepEqual(recipients(), [`${late}@example.test`]);
  await run("2027-03-02 09:00");
  assert.deepEqual(recipients(), [`${early}@example.test`, `${paused}@example.test`].sort());
});

test("no email to unconfirmed, missing or disabled accounts", async () => {
  await newUser({}, { isEmailVerified: false });
  await newUser({}, { status: "blocked" });
  await newUser({}, { email: "victim@example.test, me@example.test" });
  const gone = await newUser();
  await h.User.deleteOne({ _id: h.users[gone].id });
  const noAddress = await newUser();
  await h.User.collection.updateOne({ email: `${noAddress}@example.test` }, { $set: { email: "" } });

  const result = await run("2027-03-01 09:00");
  assert.deepEqual([result.due, result.skipped, result.errors], [5, 5, 0]);
  assert.equal(outbox.length, 0);
  assert.equal(await h.Reminder.countDocuments(), 0);
});

test("reminders turned off, or the day saved, while the job runs: not sent", async () => {
  // Sent five at a time: the first five change the other two
  const users = [];
  for (let i = 0; i < 7; i += 1) users.push(await newUser());
  mail.sendEmail = async (message) => {
    outbox.push(message);
    await h.Preference.updateOne({ user: h.users[users[5]].id }, { enabled: false });
    await h.put(users[6], 2027, 60, { saved: true });
  };
  const result = await run("2027-03-01 09:00");
  assert.deepEqual([result.sent, result.skipped], [5, 2]);
});

test("a run that crosses midnight in India stops sending", async () => {
  await newUser({ time: "23:55" });
  let calls = 0;
  const clock = () => ist((calls += 1) === 1 ? "2027-03-01 23:59" : "2027-03-02 00:00");
  assert.equal((await runReminders({ clock })).skipped, 1);
  assert.equal(outbox.length, 0);
});

/* Once only */

test("repeated runs, a changed time and a missed run: one email a day", async () => {
  const a = await newUser();
  assert.equal((await run("2027-03-01 15:10")).sent, 1, "caught up later the same day");
  for (const at of ["15:10", "15:15", "23:55"]) assert.equal((await run(`2027-03-01 ${at}`)).due, 0);
  await h.Preference.updateOne({ user: h.users[a].id }, { time: "18:00" });
  assert.equal((await run("2027-03-01 18:00")).due, 0);
  assert.equal((await run("2027-03-02 18:00")).sent, 1);
  assert.equal(outbox.length, 2);
});

test("jobs running at the same time send each reminder once", async () => {
  for (let i = 0; i < 12; i += 1) await newUser();
  const results = await Promise.all(range(1, 6).map(() => run("2027-03-01 09:00")));
  assert.equal(outbox.length, 12);
  assert.equal(new Set(outbox.map((m) => m.to)).size, 12);
  assert.equal(results.reduce((sum, r) => sum + r.sent, 0), 12);
  assert.equal(results.reduce((sum, r) => sum + r.errors, 0), 0);
});

test("more users than one batch are all reached", async () => {
  const users = range(1, 230).map((i) => ({ firstName: `U${i}`, email: `batch${i}@example.test`, password: "x".repeat(60), isEmailVerified: true }));
  const created = await h.User.insertMany(users);
  await h.Preference.insertMany(created.map((user) => ({ user: user._id, enabled: true })));
  assert.equal((await run("2027-03-01 09:00")).sent, 230);
  assert.equal(new Set(outbox.map((m) => m.to)).size, 230);
});

test("a dry run counts, but sends and stores nothing", async () => {
  await newUser();
  const result = await run("2027-03-01 09:00", { dryRun: true });
  assert.deepEqual([result.due, result.sent], [1, 0]);
  assert.equal(outbox.length + (await h.Reminder.countDocuments()), 0);
});

/* Failures */

test("a temporary failure is retried later, then recorded as sent", async () => {
  const a = await newUser();
  mail.sendEmail = async () => { throw mailError({ code: "application_error", responseCode: 500 }, `try later <${a}@example.test>`); };
  assert.equal((await run("2027-03-01 09:00")).retry, 1);
  let [record] = await records(a);
  assert.deepEqual([record.status, record.attempts, record.sentAt], ["retry", 1, null]);
  assert.match(record.lastError, /application_error: try later <<email>>/);
  assert.ok(!record.lastError.includes("@"), "no address in the record");

  mail.sendEmail = async (message) => { outbox.push(message); };
  assert.equal((await run("2027-03-01 09:04")).due, 0);
  assert.equal((await run("2027-03-01 09:05")).sent, 1);
  [record] = await records(a);
  assert.deepEqual([record.status, record.attempts, record.lastError], ["sent", 2, null]);
  assert.equal((await run("2027-03-01 12:00")).due, 0);
});

test("jobs retrying at the same time send once", async () => {
  const a = await newUser();
  mail.sendEmail = async () => { throw mailError({ responseCode: 503 }); };
  await run("2027-03-01 09:00");
  mail.sendEmail = async (message) => { outbox.push(message); };
  await Promise.all(range(1, 6).map(() => run("2027-03-01 09:05")));
  assert.equal(outbox.length, 1);
  assert.equal((await records(a))[0].attempts, 2);
});

test("retries stop after the limit, when the day is saved, and at midnight", async () => {
  const [a, b] = [await newUser(), await newUser({ time: "23:00" })];
  let tries = 0;
  mail.sendEmail = async () => { tries += 1; throw mailError({ responseCode: 503 }); };
  for (const hour of ["09", "10", "11", "12", "13", "14", "15"]) await run(`2027-03-01 ${hour}:00`);
  assert.equal(tries, MAX_ATTEMPTS);
  assert.deepEqual((await records(a)).map((r) => [r.status, r.attempts]), [["failed", MAX_ATTEMPTS]]);

  await run("2027-03-01 23:00");
  await save(b, 2027, [60]);
  assert.equal((await run("2027-03-01 23:30")).due, 0);
  await run("2027-03-02 00:00");
  assert.deepEqual((await records(b)).map((r) => [r.date, r.status]), [["2027-03-01", "failed"]]);
});

test("a permanent refusal isn't retried and doesn't affect other users", async () => {
  const [a, b] = [await newUser(), await newUser()];
  mail.sendEmail = async (message) => {
    if (message.to.startsWith(`${a}@`)) throw mailError({ code: "invalid_parameter", responseCode: 422 });
    outbox.push(message);
  };
  const result = await run("2027-03-01 09:00");
  assert.deepEqual([result.failed, result.sent], [1, 1]);
  assert.equal((await records(a))[0].status, "failed");
  assert.equal((await records(b))[0].status, "sent");
  assert.equal((await run("2027-03-01 12:00")).due, 0);
});

test("the answer is lost, or the job dies while sending: unknown, never sent again", async () => {
  const [a, b] = [await newUser(), await newUser({ enabled: false })];
  mail.sendEmail = async () => { throw mailError({ code: "ETIMEDOUT" }); };
  assert.equal((await run("2027-03-01 09:00")).unknown, 1);

  const started = ist("2027-03-01 09:00");
  await h.Preference.updateOne({ user: h.users[b].id }, { enabled: true });
  await h.Reminder.create({
    user: h.users[b].id, challenge: "daily-savings-2027", day: 60, date: "2027-03-01",
    scheduledFor: started, status: "sending", attempts: 1, lastAttemptAt: started,
  });
  mail.sendEmail = async (message) => { outbox.push(message); };
  assert.equal((await run("2027-03-01 09:10")).due, 0);
  assert.equal((await records(b))[0].status, "sending", "it may still be working");
  await runReminders({ clock: () => new Date(started.getTime() + CLAIM_MS + 1000) });
  assert.equal((await records(b))[0].status, "unknown");
  assert.equal((await records(a))[0].status, "unknown");
  assert.equal(outbox.length, 0);
});

test("how each kind of mail error is judged", () => {
  for (const [props, expected] of [
    [{ code: "EMAIL_NOT_CONFIGURED" }, "retry"],
    [{ code: "validation_error", responseCode: 401 }, "retry"],
    [{ code: "validation_error", responseCode: 403 }, "retry"],
    [{ code: "rate_limit_exceeded", responseCode: 429 }, "retry"],
    [{ code: "daily_quota_exceeded", responseCode: 429 }, "retry"],
    [{ code: "application_error", responseCode: 500 }, "retry"],
    [{ code: "HTTP_502", responseCode: 502 }, "retry"],
    [{ code: "concurrent_idempotent_requests", responseCode: 409 }, "retry"],
    [{ code: "invalid_idempotent_request", responseCode: 409 }, "unknown"],
    [{ code: "invalid_parameter", responseCode: 422 }, "failed"],
    [{ code: "validation_error", responseCode: 400 }, "failed"],
    [{ code: "EENVELOPE" }, "failed"],
    [{ code: "ENOTFOUND", syscall: "getaddrinfo" }, "retry"],
    [{ code: "ECONNREFUSED", syscall: "connect" }, "retry"],
    [{ code: "UND_ERR_CONNECT_TIMEOUT" }, "retry"],
    [{ code: "ECONNRESET", syscall: "read" }, "unknown"],
    [{ code: "UND_ERR_SOCKET" }, "unknown"],
    [{ code: "ETIMEDOUT" }, "unknown"],
  ]) {
    assert.equal(outcomeOf(mailError(props)), expected, JSON.stringify(props));
  }
});

/* The real mailer */

test("end to end with the real mailer: Resend unreachable, then failing, then delivered once", async () => {
  const a = await newUser();
  delete require.cache[require.resolve("../../src/config/mail")];
  mail.sendEmail = require("../../src/config/mail").sendEmail;
  Object.assign(process.env, { RESEND_API_KEY: KEY, MAIL_FROM: "no-reply@example.test", MAIL_FROM_NAME: "Daily Routine" });
  const resend = startFakeResend();
  try {
    resend.fail(resend.networkError("ECONNREFUSED", "connect"));
    assert.equal((await run("2027-02-25 09:00")).retry, 1);
    resend.fail({ status: 500, name: "application_error" });
    assert.equal((await run("2027-02-25 09:05")).retry, 1);
    assert.equal((await run("2027-02-25 09:15")).sent, 1);

    assert.equal(resend.messages.length, 1);
    const [sent] = resend.messages;
    assert.equal(sent.to, `${a}@example.test`);
    assert.equal(sent.idempotencyKey, `savings-reminder/${(await records(a))[0]._id}`);
    assert.match(sent.text, /Day 56/);
    assert.match(sent.html, /href="https:\/\/app\.example\.test\/dashboard\/savings\?year=2027"/);
  } finally {
    resend.stop();
  }
});

/* The email and its button */

test("no currency in the email or in any Savings message", () => {
  const currency = /\bRs\b|\bINR\b|[₹€£]|\$\d|rupee/i;
  const { html, text } = email({ alreadyFunded: 20 });
  assert.doesNotMatch(html + text, currency);
  const folder = path.join(__dirname, "../../src/services/savings");
  for (const file of fs.readdirSync(folder)) {
    assert.doesNotMatch(fs.readFileSync(path.join(folder, file), "utf8"), currency, file);
  }
});

const email = (props) => reminderEmail({ firstName: "Asha", year: 2027, day: 56, alreadyFunded: 0, hasProgress: true, ...props });

test("one button, to the configured site and the right year, without secrets", () => {
  for (const [client, expected] of [
    ["https://app.example.test", "https://app.example.test/dashboard/savings?year=2028"],
    ["https://app.example.test/", "https://app.example.test/dashboard/savings?year=2028"],
    ["http://localhost:5173", "http://localhost:5173/dashboard/savings?year=2028"],
  ]) {
    process.env.CLIENT_URL = client;
    const { html } = email({ year: 2028, day: 366 });
    assert.deepEqual([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]), [expected]);
    assert.equal(html.match(/OPEN MY SAVINGS/g).length, 1);
    assert.match(html, />366</);
    assert.match(html, /31-12-2028/);
    assert.doesNotMatch(html, /token|password|undefined|null/i);
  }
  for (const year of [2026, 2101, "2027&next=//evil.test", undefined]) assert.throws(() => savingsUrl(year));
});

test("a name can't add HTML to the email", () => {
  const { html } = email({ firstName: '<a href="https://evil.test">x</a>' });
  assert.ok(!html.includes("<a href=\"https://evil.test"));
  assert.match(html, /Hello &lt;a/);
});

test("without a valid CLIENT_URL the run stops before claiming anything", async () => {
  await newUser();
  for (const value of ["", "app.example.test", "javascript:alert(1)"]) {
    process.env.CLIENT_URL = value;
    await assert.rejects(run("2027-03-01 09:00"), /CLIENT_URL/);
  }
  assert.equal(await h.Reminder.countDocuments(), 0);
});
