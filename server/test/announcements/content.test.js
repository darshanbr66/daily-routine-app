const { createHarness, startFakeResend, enableSending, disableSending, CONTENT } = require("./setup");
const { test, before, after, beforeEach, describe } = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const request = require("supertest");

const h = createHarness();
let resend;
let count = 0;

before(async () => {
  await h.start();
  resend = startFakeResend();
  await h.makeSubscriber("Asha");
  await h.makeUser("NoConsent", { isEmailVerified: true });
  await h.makeSubscriber("Unverified", { isEmailVerified: false });
  await h.makeSubscriber("Blocked", { status: "blocked" });
  await h.makeSubscriber("Inactive", { status: "inactive" });
  await h.makeSubscriber("Bounced");
  await h.EmailPreference.updateOne({ user: h.users.Bounced.id }, { suppressedAt: new Date(), suppressedReason: "bounce" });
  await h.makeSubscriber("Left");
  await h.EmailPreference.updateOne({ user: h.users.Left.id }, { productUpdates: false });
});
after(async () => {
  resend.stop();
  disableSending();
  await h.stop();
});
beforeEach(async () => {
  enableSending();
  // A new administrator each time: writes are limited per person
  count += 1;
  await h.makeUser("admin", { role: "admin", email: `admin${count}@example.test` });
  resend.messages.length = 0;
});

const create = async (changes = {}) => (await h.post("/admin/announcements", "admin", { ...CONTENT, ...changes })).body.data;
const act = (id, action, body) => h.post(`/admin/announcements/${id}/${action}`, "admin", body);

describe("content", () => {
  test("dangerous content is removed or refused", async () => {
    const saved = await create({
      blocks: [
        { type: "text", html: '<p onclick="x()">Hi<script>alert(1)</script><img src=x onerror=y><a href="javascript:x">a</a></p>', extra: 1 },
        { type: "text", html: "<svg onload=x>plain" },
      ],
    });
    const stored = JSON.stringify(saved.blocks);
    assert.doesNotMatch(stored, /script|onclick|onerror|<svg|<img|extra/);
    for (const blocks of [
      [{ type: "html", html: "<p>x</p>" }],
      [{ type: "constructor" }],
      [null],
      "text",
      [{ type: "button", label: "x", url: "javascript:alert(1)" }],
      [{ type: "button", label: "x", url: "http://example.org" }],
      [{ type: "button", label: "x", url: "https://user:pass@example.org" }],
      [{ type: "image", key: "../../secret", alt: "x" }],
      [{ type: "heading", text: { $ne: 1 } }],
      Array.from({ length: 51 }, () => ({ type: "divider" })),
    ]) {
      assert.equal((await h.post("/admin/announcements", "admin", { ...CONTENT, blocks })).status, 400, JSON.stringify(blocks).slice(0, 60));
    }
    assert.equal((await h.post("/admin/announcements", "admin", { ...CONTENT, subject: "x".repeat(151) })).status, 400);
  });

  test("the preview is the real email, with text escaped", async () => {
    const { _id } = await create({ subject: "<b>Hi</b>" });
    const { data } = (await act(_id, "preview")).body;
    assert.match(data.html, /Hello &lt;there&gt;/);
    assert.match(data.html, /<title>&lt;b&gt;Hi&lt;\/b&gt;<\/title>/);
    assert.match(data.html, /href="https:\/\/example\.org\/new\?a=1&amp;b=2"/);
    assert.match(data.html, /<strong>news<\/strong>/);
    assert.match(data.html, /http:\/\/localhost:5173\/unsubscribe"/);
    assert.match(data.text, /Open: https:\/\/example\.org/);
    assert.doesNotMatch(data.html + data.text, /%%/);
  });

  test("unfinished drafts can be saved but not scheduled", async () => {
    for (const [change, message] of [
      [{ subject: "" }, /subject/],
      [{ blocks: [] }, /content/],
      [{ blocks: [{ type: "divider" }] }, /content/],
      [{ blocks: [{ type: "heading" }] }, /Block 1/],
      [{ blocks: [{ type: "heading", text: "a" }, { type: "button", label: "Go" }] }, /Block 2.*link/],
      [{ blocks: [{ type: "image", key: "a".repeat(32) }] }, /description/],
    ]) {
      const answer = await act((await create(change))._id, "schedule");
      assert.equal(answer.status, 400);
      assert.match(answer.body.message, message);
    }
  });

  test("an email too long for mail apps is refused", async () => {
    const html = `<p>${"long ".repeat(3900)}</p>`;
    const { _id } = await create({ blocks: Array.from({ length: 4 }, () => ({ type: "text", html })) });
    assert.equal((await act(_id, "preview")).status, 200);
    const more = await h.patch(`/admin/announcements/${_id}`, "admin", { ...CONTENT, blocks: Array.from({ length: 5 }, () => ({ type: "text", html })) });
    if (more.status === 200) assert.equal((await act(_id, "preview")).status, 400);
    else assert.equal(more.status, 413);
  });
});

describe("images", () => {
  const upload = (buffer, name = "a.png") =>
    request(h.app).post(`${h.API}/admin/announcements/images`).set("Authorization", `Bearer ${h.users.admin.token}`).attach("file", buffer, name);
  const picture = (format, options = {}) =>
    sharp({ create: { width: 1600, height: 40, channels: 3, background: "#4f46e5" } }).withMetadata(options).toFormat(format).toBuffer();

  test("are encoded again, made smaller and shown publicly", async () => {
    const original = await picture("jpeg", { exif: { IFD0: { Copyright: "home address" } } });
    assert.ok(original.includes("home address"));
    const { body, status } = await upload(original);
    assert.equal(status, 201);
    const shown = await request(h.app).get(`${h.API}/announcements/images/${body.data.key}`);
    assert.equal(shown.status, 200);
    assert.equal(shown.headers["content-type"], "image/jpeg");
    assert.equal(shown.headers["cross-origin-resource-policy"], "cross-origin");
    assert.ok(!shown.body.includes("home address"));
    assert.equal((await sharp(shown.body).metadata()).width, 1200);

    const { _id } = await create({ blocks: [{ type: "image", key: body.data.key, alt: 'A "new" page' }] });
    assert.match((await act(_id, "preview")).body.data.html, new RegExp(`images/${body.data.key}" alt="A &quot;new&quot; page"`));
  });

  test("other files are refused", async () => {
    assert.equal((await upload(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "a.svg")).status, 400);
    assert.equal((await upload(Buffer.from("not an image"))).status, 400);
    assert.equal((await upload(await picture("gif"))).status, 400);
    assert.equal((await upload(Buffer.alloc(901 * 1024))).status, 400);
    assert.equal((await h.post("/admin/announcements/images")).status, 400);
    for (const key of ["x", "a".repeat(32)]) assert.equal((await request(h.app).get(`${h.API}/announcements/images/${key}`)).status, 404);
  });
});

describe("audience", () => {
  test("only active, verified, consenting people without bounces count", async () => {
    const { _id } = await create();
    const { data } = (await h.get(`/admin/announcements/${_id}/audience`)).body;
    assert.equal(data.eligible, 1);
    assert.deepEqual(data.suggestions.map(({ name }) => name), ["Asha Test"]);
    assert.equal(JSON.stringify(data).includes("nsubscribeToken"), false);
    assert.equal((await h.get(`/admin/announcements/${_id}/audience?search=bounced`)).body.data.suggestions.length, 0);
  });

  test("selecting people doesn't make them eligible", async () => {
    const users = ["Asha", "NoConsent", "Unverified", "Blocked", "Bounced", "Left"].map((key) => h.users[key].id);
    const { _id } = await create({ audience: { type: "selected", users } });
    const { data } = (await h.get(`/admin/announcements/${_id}/audience`)).body;
    assert.equal(data.eligible, 1);
    assert.deepEqual(data.selected.filter(({ eligible }) => eligible).map(({ name }) => name), ["Asha Test"]);
    assert.equal(data.selected.length, 6);

    const none = await create({ audience: { type: "selected", users: [h.users.NoConsent.id] } });
    assert.equal((await act(none._id, "schedule")).status, 409);
    for (const audience of [{ type: "selected", users: ["x"] }, { type: "everyone" }, { type: "selected" }, null]) {
      assert.equal((await h.post("/admin/announcements", "admin", { ...CONTENT, audience })).status, 400);
    }
  });
});

describe("sending gate", () => {
  const refusedWith = async (changes) => {
    enableSending();
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) delete process.env[key];
      else process.env[key] = value;
    }
    const { _id } = await create();
    const schedule = await act(_id, "schedule");
    const testEmail = await act(_id, "test");
    assert.equal(schedule.status, 409, JSON.stringify(changes));
    assert.equal(testEmail.status, 409);
    assert.equal((await act(_id, "preview")).status, 200, "previews still work");
    assert.equal((await h.get("/admin/announcements/sending-status")).body.data.enabled, false);
    const { runAnnouncements } = require("../../src/services/announcements/deliveryJob");
    assert.ok((await runAnnouncements()).skipped);
    assert.equal(resend.messages.length, 0);
  };

  test("is closed by default", async () => {
    await refusedWith({ ANNOUNCEMENTS_ENABLED: null, ANNOUNCEMENT_SENDER_DOMAIN: null });
  });
  test("is closed unless the sender is on the approved domain", async () => {
    await refusedWith({ ANNOUNCEMENTS_ENABLED: "yes" });
    await refusedWith({ ANNOUNCEMENT_SENDER_DOMAIN: null });
    await refusedWith({ MAIL_FROM: "news@other.example.org" });
    await refusedWith({ MAIL_FROM: "news@sub.mail.example.org" });
    await refusedWith({ MAIL_FROM: "onboarding@resend.dev", ANNOUNCEMENT_SENDER_DOMAIN: "resend.dev" });
    await refusedWith({ RESEND_API_KEY: null });
  });
  test("resuming is refused too", async () => {
    const { _id } = await create();
    await act(_id, "schedule");
    await act(_id, "pause");
    process.env.ANNOUNCEMENTS_ENABLED = "false";
    assert.equal((await act(_id, "resume")).status, 409);
    enableSending();
    await act(_id, "cancel");
  });
});

test("a test email goes only to the signed-in administrator", async () => {
  const { _id } = await create();
  assert.equal((await act(_id, "test", { to: "victim@example.test" })).status, 200);
  assert.equal(resend.messages.length, 1);
  assert.equal(resend.messages[0].to, h.users.admin.email);
  assert.equal(resend.messages[0].subject, "[Test] What's new");
  assert.equal(await h.AnnouncementDelivery.countDocuments(), 0);
});

describe("steps", () => {
  const later = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const status = async (id) => (await h.get(`/admin/announcements/${id}`)).body.data.status;

  test("draft, scheduled, back to draft, paused, resumed, cancelled", async () => {
    const { _id } = await create();
    assert.equal((await act(_id, "schedule", { scheduledAt: later() })).body.data.status, "scheduled");
    assert.equal((await h.patch(`/admin/announcements/${_id}`, "admin", CONTENT)).status, 409, "no edits once scheduled");
    assert.equal((await h.del(`/admin/announcements/${_id}`)).status, 409);
    assert.equal((await act(_id, "schedule")).status, 409);
    assert.equal((await act(_id, "unschedule")).body.data.status, "draft");
    await act(_id, "schedule", { scheduledAt: later() });
    assert.equal((await act(_id, "pause")).body.data.status, "paused");
    assert.equal((await act(_id, "pause")).status, 409);
    assert.equal((await act(_id, "resume")).body.data.status, "scheduled");
    assert.equal((await act(_id, "cancel")).body.data.status, "cancelled");
    for (const action of ["resume", "schedule", "pause", "cancel", "unschedule"]) {
      assert.equal((await act(_id, action)).status, 409, action);
    }
    const actions = (await h.audit({ targetId: _id })).map(({ action }) => action.split(".")[1]);
    assert.deepEqual(actions, ["created", "scheduled", "unscheduled", "scheduled", "paused", "resumed", "cancelled"]);
  });

  test("impossible times are refused", async () => {
    const { _id } = await create();
    for (const scheduledAt of ["tomorrow", "2020-01-01T00:00:00Z", "2027-01-01T10:00", 5, "2099-01-01T00:00:00Z"]) {
      assert.equal((await act(_id, "schedule", { scheduledAt })).status, 400, String(scheduledAt));
    }
    assert.equal(await status(_id), "draft");
  });

  test("drafts can be deleted, and the log keeps the subject", async () => {
    const { _id } = await create({ subject: "Short-lived" });
    assert.equal((await h.del(`/admin/announcements/${_id}`)).status, 200);
    assert.equal((await h.get(`/admin/announcements/${_id}`)).status, 404);
    const [record] = await h.audit({ action: "announcement.deleted" });
    assert.equal(record.targetName, "Short-lived");
  });

  test("the list searches, filters and never carries the email itself", async () => {
    await create({ subject: "Findable (1)" });
    const answer = await h.get(`/admin/announcements?status=draft&search=${encodeURIComponent("able (1")}`);
    assert.equal(answer.body.pagination.total, 1);
    assert.doesNotMatch(answer.text, /<html|blocks/);
    assert.equal((await h.get("/admin/announcements?status=gone")).status, 400);
  });
});
