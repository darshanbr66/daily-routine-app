const { createHarness, enableSending, disableSending } = require("./setup");
const { test, before, after, beforeEach, describe } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const request = require("supertest");

const h = createHarness();
const SECRET = `whsec_${crypto.randomBytes(24).toString("base64")}`;
let n = 0;
let delivery;

before(h.start);
after(async () => {
  delete process.env.RESEND_WEBHOOK_SECRET;
  disableSending();
  await h.stop();
});
beforeEach(async () => {
  enableSending();
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  n += 1;
  await h.makeSubscriber("asha", { email: `asha${n}@example.test` });
  delivery = await h.AnnouncementDelivery.create({
    announcement: new mongoose.Types.ObjectId(),
    user: h.users.asha.id,
    status: "sent",
    attempts: 1,
    sentAt: new Date(),
  });
});

const sign = (body, { secret = SECRET, id = "msg_1", at = Math.floor(Date.now() / 1000) } = {}) => ({
  "svix-id": id,
  "svix-timestamp": String(at),
  "svix-signature": `v1,bm9wZQ== v1,${crypto.createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${at}.${body}`).digest("base64")}`,
});
const post = (body, headers) =>
  request(h.app).post(`${h.API}/webhooks/resend`).set("Content-Type", "application/json").set(headers).send(body);
const event = (type, data = {}) =>
  JSON.stringify({ type, created_at: new Date().toISOString(), data: { email_id: "re-1", tags: { announcement_delivery: String(delivery._id) }, ...data } });
const send = (type, data) => {
  const body = event(type, data);
  return post(body, sign(body));
};
const stored = () => h.AnnouncementDelivery.findById(delivery._id).lean();
const preference = () => h.EmailPreference.findOne({ user: h.users.asha.id }).lean();
const setStatus = (status) => h.AnnouncementDelivery.updateOne({ _id: delivery._id }, { status });

describe("signature", () => {
  test("wrong, missing, changed or old ones are refused", async () => {
    const body = event("email.bounced", { bounce: { type: "Permanent" } });
    const other = `whsec_${crypto.randomBytes(24).toString("base64")}`;
    const minutesAgo = Math.floor(Date.now() / 1000) - 6 * 60;
    for (const [sentBody, headers] of [
      [body, {}],
      [body, sign(body, { secret: other })],
      [`${body} `, sign(body)],
      [body, sign(body, { at: minutesAgo })],
      [body, { ...sign(body), "svix-timestamp": "soon" }],
      [body, { ...sign(body), "svix-signature": "v1," }],
    ]) {
      assert.equal((await post(sentBody, headers)).status, 400);
    }
    assert.equal((await stored()).status, "sent");
    assert.equal((await preference()).suppressedAt, null);
  });

  test("without a secret nothing is accepted", async () => {
    delete process.env.RESEND_WEBHOOK_SECRET;
    const body = event("email.bounced");
    assert.equal((await post(body, sign(body))).status, 503);
  });
});

test("a permanent bounce stops future announcements, even when repeated", async () => {
  for (let i = 0; i < 2; i += 1) assert.equal((await send("email.bounced", { bounce: { type: "Permanent" } })).status, 200);
  assert.equal((await stored()).status, "bounced");
  assert.equal((await preference()).suppressedReason, "bounce");
  const { eligibleRecipient } = require("../../src/repositories/emailPreference.repository");
  assert.equal(await eligibleRecipient(h.users.asha.id), null);

  await h.patch("/email-preferences", "asha", { productUpdates: true });
  assert.equal((await h.get("/email-preferences", "asha")).body.data.suppressed, true);
  assert.equal(await eligibleRecipient(h.users.asha.id), null, "consent doesn't undo it");
});

test("a temporary bounce is recorded without blocking the address", async () => {
  for (const type of ["Transient", "Temporary", "Undetermined", undefined]) {
    await setStatus("sent");
    await send("email.bounced", { bounce: { type } });
    assert.equal((await stored()).status, "bounced");
  }
  assert.equal((await preference()).suppressedAt, null);
});

test("events out of order end the same", async () => {
  await send("email.bounced", { bounce: { type: "Permanent" } });
  await send("email.delivered");
  await send("email.sent");
  assert.equal((await stored()).status, "bounced");
});

test("an unknown delivery is settled by the event", async () => {
  await setStatus("unknown");
  await send("email.delivered");
  const { status, deliveredAt, providerId } = await stored();
  assert.deepEqual([status, Boolean(deliveredAt), providerId], ["sent", true, "re-1"]);
});

test("a complaint blocks the address but it counts as sent", async () => {
  await send("email.complained");
  assert.equal((await stored()).status, "sent");
  assert.ok((await stored()).complainedAt);
  assert.equal((await preference()).suppressedReason, "complaint");
});

test("suppressed and failed", async () => {
  await send("email.failed");
  assert.equal((await stored()).status, "failed");
  await send("email.suppressed");
  assert.equal((await stored()).status, "bounced");
  assert.ok((await preference()).suppressedAt);
});

test("events about other emails and unknown kinds are ignored", async () => {
  for (const [type, data] of [
    ["email.bounced", { tags: undefined, bounce: { type: "Permanent" } }],
    ["email.bounced", { tags: { announcement_delivery: { $ne: 1 } } }],
    ["email.bounced", { tags: { announcement_delivery: new mongoose.Types.ObjectId().toHexString() } }],
    ["constructor", {}],
    ["email.opened", {}],
  ]) {
    assert.equal((await send(type, data)).status, 200);
  }
  assert.equal((await stored()).status, "sent");
  assert.equal((await preference()).suppressedAt, null);
});

test("tags as a list work too", async () => {
  await send("email.bounced", { tags: [{ name: "announcement_delivery", value: String(delivery._id) }] });
  assert.equal((await stored()).status, "bounced");
});
