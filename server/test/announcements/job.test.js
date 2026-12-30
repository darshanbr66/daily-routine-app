const { createHarness, startFakeResend, enableSending, disableSending, CONTENT } = require("./setup");
const { test, before, after, beforeEach, describe } = require("node:test");
const assert = require("node:assert/strict");

const h = createHarness();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
let resend;
let job;
let announcements;
let now;
let count = 0;
const { error: logError } = console;

before(async () => {
  await h.start();
  resend = startFakeResend();
  job = require("../../src/services/announcements/deliveryJob");
  announcements = require("../../src/repositories/announcement.repository");
  console.error = () => {};
});
after(async () => {
  console.error = logError;
  resend.stop();
  disableSending();
  await h.stop();
});
beforeEach(async () => {
  enableSending();
  delete process.env.ANNOUNCEMENT_HOURLY_LIMIT;
  delete process.env.ANNOUNCEMENT_DAILY_LIMIT;
  resend.reset();
  resend.messages.length = 0;
  for (const model of ["User", "EmailPreference", "Announcement", "AnnouncementDelivery", "AdminLock"]) await h[model].deleteMany({});
  // Noon UTC tomorrow: after every "schedule now", far from midnight
  now = new Date(new Date(Date.now() + 24 * HOUR).setUTCHours(12, 0, 0, 0));
  count += 1;
  // A new administrator each time: writes are limited per person
  await h.makeUser("admin", { role: "admin", email: `admin${count}@example.test` });
});

const run = (options) => job.runAnnouncements({ clock: () => new Date(now), ...options });
const wait = (ms) => { now = new Date(now.getTime() + ms); };
const subscribers = async (total) => {
  for (let i = 0; i < total; i += 1) await h.makeSubscriber(`s${i}`, { email: `s${i}-${count}@example.test` });
};
const act = (id, action, body) => h.post(`/admin/announcements/${id}/${action}`, "admin", body);
const scheduled = async (changes = {}) => {
  const { _id } = (await h.post("/admin/announcements", "admin", { ...CONTENT, ...changes })).body.data;
  const answer = await act(_id, "schedule");
  assert.equal(answer.status, 200, answer.text);
  return _id;
};
const get = async (id) => (await h.get(`/admin/announcements/${id}`)).body.data;
const recipients = () => resend.messages.map(({ to }) => to).sort();
const assertNoDuplicates = () => assert.equal(new Set(recipients()).size, recipients().length);

test("sends to every eligible person once, then completes", async () => {
  await subscribers(3);
  await h.makeUser("quiet", { isEmailVerified: true, email: `quiet${count}@example.test` });
  const id = await scheduled();
  assert.equal((await run()).sent, 3);
  assert.deepEqual(recipients(), [0, 1, 2].map((i) => `s${i}-${count}@example.test`));
  const announcement = await get(id);
  assert.equal(announcement.status, "completed");
  assert.deepEqual(announcement.progress, { sent: 3 });
  assert.equal((await run()).sent, 0);
  assertNoDuplicates();

  const [message] = resend.messages;
  const { unsubscribeToken } = await h.EmailPreference.findOne({ user: h.users.s0.id }).select("+unsubscribeToken");
  const own = resend.messages.find(({ to }) => to === h.users.s0.email);
  assert.equal(own.headers["List-Unsubscribe"], `<http://localhost:5173/api/v1/announcements/unsubscribe/${unsubscribeToken}>`);
  assert.equal(own.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.ok(own.html.includes(`/unsubscribe#${unsubscribeToken}`) && own.text.includes(unsubscribeToken));
  assert.equal(message.from, "news@mail.example.org");
  assert.equal(message.tags[0].name, "announcement_delivery");
  assert.match(message.idempotencyKey, /^announcement\/[a-f0-9]{24}$/);
});

test("nothing before its time", async () => {
  await subscribers(1);
  const { _id } = (await h.post("/admin/announcements", "admin", CONTENT)).body.data;
  await act(_id, "schedule", { scheduledAt: new Date(now.getTime() + HOUR).toISOString() });
  assert.equal((await run()).sent, 0);
  wait(HOUR);
  assert.equal((await run()).sent, 1);
});

test("a dry run writes and sends nothing", async () => {
  await subscribers(2);
  const id = await scheduled();
  assert.deepEqual(await run({ dryRun: true }), { enabled: true, due: 1, eligible: 2, budget: 20 });
  assert.equal((await get(id)).status, "scheduled");
  assert.equal(await h.AnnouncementDelivery.countDocuments(), 0);
  assert.equal(resend.messages.length, 0);
});

describe("limits", () => {
  test("20 an hour by default, continued later without duplicates", async () => {
    await subscribers(25);
    const id = await scheduled();
    assert.equal((await run()).sent, 20);
    wait(5 * MINUTE);
    assert.equal((await run()).sent, 0);
    assert.equal((await get(id)).status, "sending");
    wait(HOUR);
    assert.equal((await run()).sent, 5);
    assert.equal((await get(id)).status, "completed");
    assertNoDuplicates();
  });

  test("the daily limit starts again at midnight UTC, over all announcements", async () => {
    process.env.ANNOUNCEMENT_HOURLY_LIMIT = "100";
    process.env.ANNOUNCEMENT_DAILY_LIMIT = "3";
    await subscribers(2);
    const first = await scheduled();
    const second = await scheduled({ subject: "Second" });
    assert.equal((await run()).sent, 3);
    assert.equal((await get(first)).status, "completed");
    wait(11 * HOUR);
    assert.equal((await run()).sent, 0);
    wait(2 * HOUR);
    assert.equal((await run()).sent, 1);
    assert.equal((await get(second)).status, "completed");
  });

  test("the provider's daily quota: wait until tomorrow, nobody is lost", async () => {
    await subscribers(2);
    const id = await scheduled();
    resend.fail({ status: 429, name: "daily_quota_exceeded" });
    await run();
    const waiting = await get(id);
    assert.equal(waiting.status, "sending");
    assert.deepEqual(waiting.progress, { pending: 2 });
    assert.equal(new Date(waiting.waitingUntil).getUTCHours(), 0);
    wait(5 * MINUTE);
    assert.equal((await run()).waiting, true);
    wait(12 * HOUR);
    assert.equal((await run()).sent, 2);
    assert.equal((await get(id)).waitingUntil, null);
  });
});

describe("failures", () => {
  test("a broken setup pauses the announcement with a reason", async () => {
    await subscribers(2);
    for (const failure of [
      { status: 403, name: "validation_error", message: "The domain is not verified" },
      { status: 401, name: "restricted_api_key" },
      { status: 422, name: "invalid_from_address" },
      { status: 429, name: "monthly_quota_exceeded" },
    ]) {
      const id = await scheduled();
      resend.fail(failure);
      await run();
      const paused = await get(id);
      assert.equal(paused.status, "paused", failure.name);
      assert.ok(paused.pauseReason);
      assert.deepEqual(paused.progress, { pending: 2 });
      await act(id, "cancel");
    }
    assert.equal(resend.messages.length, 0);
  });

  test("a server error is tried again with the same key", async () => {
    await subscribers(1);
    const id = await scheduled();
    resend.fail({ status: 500, name: "internal_server_error" });
    assert.equal((await run()).retry, 1);
    assert.equal((await run()).sent, 0, "not before the delay");
    wait(5 * MINUTE);
    assert.equal((await run()).sent, 1);
    assert.equal((await get(id)).status, "completed");
  });

  test("a server error is not tried again once the key may be forgotten", async () => {
    await subscribers(1);
    const id = await scheduled();
    resend.fail({ status: 500, name: "internal_server_error" });
    await run();
    await act(id, "pause");
    wait(24 * HOUR);
    await act(id, "resume");
    assert.equal((await run()).unknown, 1);
    assert.equal(resend.messages.length, 0);
    assert.equal((await get(id)).status, "completed");
  });

  test("a lost answer is never sent again", async () => {
    await subscribers(1);
    const id = await scheduled();
    resend.fail(resend.networkError("ECONNRESET", "read"));
    assert.equal((await run()).unknown, 1);
    wait(HOUR);
    await run();
    assert.equal(resend.messages.length, 0);
    assert.deepEqual((await get(id)).progress, { unknown: 1 });
  });

  test("never connected: five tries, then failed", async () => {
    await subscribers(1);
    const id = await scheduled();
    resend.failAlways(resend.networkError("ECONNREFUSED", "connect"));
    for (let i = 0; i < 6; i += 1) {
      await run();
      wait(3 * HOUR);
    }
    const [delivery] = await h.AnnouncementDelivery.find().lean();
    assert.deepEqual([delivery.status, delivery.attempts], ["failed", 5]);
    assert.equal((await get(id)).status, "completed");
  });

  test("a refused address fails alone; five in a row pause everything", async () => {
    await subscribers(8);
    const id = await scheduled();
    resend.fail({ status: 422, name: "validation_error", message: "Invalid `to` field s1@example.test" });
    const first = await run();
    assert.deepEqual([first.failed, first.sent], [1, 7]);
    const failed = await h.AnnouncementDelivery.findOne({ status: "failed" }).lean();
    assert.doesNotMatch(failed.lastError, /@/);
    assert.equal((await get(id)).status, "completed");

    const second = await scheduled({ subject: "Second" });
    resend.failAlways({ status: 422, name: "validation_error" });
    assert.equal((await run()).failed, 5);
    assert.equal((await get(second)).status, "paused");
  });

  test("an email claimed by a job that died becomes unknown", async () => {
    await subscribers(2);
    const id = await scheduled();
    await run();
    await h.AnnouncementDelivery.updateOne({ user: h.users.s0.id }, { status: "sending", sentAt: null });
    await h.Announcement.updateOne({ _id: id }, { status: "sending" });
    wait(10 * MINUTE);
    await run();
    assert.equal((await get(id)).status, "sending", "it may still be running");
    wait(10 * MINUTE);
    await run();
    assert.deepEqual((await get(id)).progress, { sent: 1, unknown: 1 });
    assert.equal((await get(id)).status, "completed");
    assertNoDuplicates();
  });
});

describe("one runner", () => {
  test("runs at the same moment send nothing twice", async () => {
    await subscribers(6);
    await scheduled();
    const results = await Promise.all([run(), run(), run(), run()]);
    assert.equal(results.filter(({ skipped }) => typeof skipped === "string").length, 3);
    assert.equal(resend.messages.length, 6);
    assertNoDuplicates();
  });

  test("a dead run's lock ends by itself; a live one's doesn't", async () => {
    await subscribers(1);
    await scheduled();
    const lock = require("../../src/services/admin/lock");
    const dead = await lock.acquire("announcements", 10 * MINUTE);
    assert.ok((await run()).skipped);
    await h.AdminLock.updateOne({ _id: "announcements" }, { expiresAt: new Date(Date.now() - 1000) });
    assert.equal((await run()).sent, 1);
    assert.equal(await lock.renew(dead), false);
  });

  test("stopping while recipients are being recorded is continued", async () => {
    await subscribers(4);
    const id = await scheduled();
    await h.Announcement.updateOne({ _id: id }, { status: "sending", startedAt: now });
    await announcements.addRecipients(id, [h.users.s0.id, h.users.s1.id]);
    assert.equal((await run()).sent, 4);
    assert.equal(await h.AnnouncementDelivery.countDocuments(), 4);
    assertNoDuplicates();
  });
});

describe("changes while sending", () => {
  const sendOne = async () => {
    process.env.ANNOUNCEMENT_HOURLY_LIMIT = "1";
    await run();
    delete process.env.ANNOUNCEMENT_HOURLY_LIMIT;
    assert.equal(resend.messages.length, 1);
  };

  test("people who can no longer receive it are skipped", async () => {
    await subscribers(5);
    const id = await scheduled();
    await sendOne();
    const rest = await h.AnnouncementDelivery.find({ status: "pending" }).lean();
    const [a, b, c, d] = rest.map(({ user }) => user);
    await h.EmailPreference.updateOne({ user: a }, { productUpdates: false });
    await h.User.updateOne({ _id: b }, { status: "blocked" });
    await h.User.updateOne({ _id: c }, { isEmailVerified: false });
    await h.EmailPreference.updateOne({ user: d }, { suppressedAt: now, suppressedReason: "complaint" });
    assert.equal((await run()).skipped, 4);
    assert.equal(resend.messages.length, 1);
    assert.deepEqual((await get(id)).progress, { sent: 1, skipped: 4 });
  });

  test("consent given after scheduling, but before the start, counts", async () => {
    await subscribers(1);
    await scheduled();
    await h.makeSubscriber("late", { email: `late${count}@example.test` });
    assert.equal((await run()).sent, 2);
  });

  test("pausing stops it, resuming continues, cancelling ends it", async () => {
    await subscribers(3);
    const id = await scheduled();
    await sendOne();
    assert.equal((await act(id, "pause")).status, 200);
    assert.equal((await run()).sent, 0);
    assert.equal((await act(id, "resume")).body.data.status, "sending");
    process.env.ANNOUNCEMENT_HOURLY_LIMIT = "2";
    assert.equal((await run()).sent, 1);
    assert.equal((await act(id, "cancel")).status, 200);
    delete process.env.ANNOUNCEMENT_HOURLY_LIMIT;
    wait(HOUR);
    assert.equal((await run()).sent, 0);
    assert.deepEqual((await get(id)).progress, { sent: 2, cancelled: 1 });
  });

  test("cancelling in the middle of a run stops the next email", async (t) => {
    await subscribers(3);
    const id = await scheduled();
    const mail = require("../../src/config/mail");
    const { sendEmail } = mail;
    t.mock.method(mail, "sendEmail", async (message) => {
      await act(id, "cancel");
      return sendEmail(message);
    });
    assert.equal((await run()).sent, 1);
    assert.deepEqual((await get(id)).progress, { sent: 1, cancelled: 2 });
  });

  test("a retry left when it was cancelled is closed too", async (t) => {
    await subscribers(1);
    const id = await scheduled();
    const mail = require("../../src/config/mail");
    t.mock.method(mail, "sendEmail", async () => {
      await act(id, "cancel");
      throw Object.assign(new Error("busy"), { responseCode: 503 });
    });
    await run();
    assert.deepEqual((await get(id)).progress, { cancelled: 1 });
  });

  test("the email stays as it was when it was scheduled", async () => {
    await subscribers(1);
    const id = await scheduled();
    await h.Announcement.updateOne({ _id: id }, { blocks: [{ type: "heading", text: "Changed" }] });
    await run();
    assert.doesNotMatch(resend.messages[0].html, /Changed/);
  });
});

test("images nobody uses are removed after a week", async () => {
  const { saveImage, openImage } = require("../../src/services/announcements/images");
  const buffer = await require("sharp")({ create: { width: 4, height: 4, channels: 3, background: "red" } }).png().toBuffer();
  const [used, unused] = [await saveImage({ buffer }), await saveImage({ buffer })];
  await h.post("/admin/announcements", "admin", { ...CONTENT, blocks: [{ type: "image", key: used, alt: "x" }] });
  await run();
  assert.ok(await openImage(unused), "still new");
  wait(8 * 24 * HOUR);
  await run();
  assert.ok(await openImage(used));
  assert.ok(!(await openImage(unused)));
});
