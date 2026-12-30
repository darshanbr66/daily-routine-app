/**
 * The app's other emails, end to end through the real mailer to a fake
 * Resend API (password reset and savings reminders: their own files).
 */
const { createHarness } = require("./savings/harness");

// The harness replaces the mailer; this file tests the real one
delete require.cache[require.resolve("../src/config/mail")];
require("../src/config/mail");

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const request = require("supertest");

const { startFakeResend, KEY } = require("./helpers/fakeResend");

const h = createHarness();
let resend;

before(async () => {
  Object.assign(process.env, { RESEND_API_KEY: KEY, MAIL_FROM: "no-reply@example.com", MAIL_FROM_NAME: "Daily Routine" });
  resend = startFakeResend();
  await h.start();
  await h.makeUser("owner");
});
after(async () => {
  await h.stop();
  resend.stop();
});
beforeEach(() => {
  resend.reset();
  resend.messages.length = 0;
});

const nextMessage = async (count = 1) => {
  const started = Date.now();
  while (resend.messages.length < count) {
    if (Date.now() - started > 3000) throw new Error("Nothing reached Resend.");
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(resend.messages.length, count);
  const message = resend.messages.at(-1);
  assert.equal(message.from, '"Daily Routine" <no-reply@example.com>');
  return message;
};
const sixDigits = (html) => />(\d{6})</.exec(html)[1];

test("savings: the confirmation code arrives as HTML and text, and confirms the address", async () => {
  assert.equal((await h.sendCode("owner")).status, 200);
  const message = await nextMessage();
  assert.equal(message.to, "owner@example.test");
  assert.match(message.subject, /Confirm your email/);
  const code = sixDigits(message.html);
  assert.ok(message.text.includes(code));
  assert.equal((await h.confirmCode("owner", code)).body.data.emailVerified, true);
});

test("savings: when Resend refuses, the answer is a clear 503 without its details", async () => {
  await h.makeUser("refused");
  resend.fail({ status: 403, name: "validation_error", message: "The example.com domain is not verified" });
  const res = await h.sendCode("refused");
  assert.equal(res.status, 503);
  assert.match(res.body.message, /couldn't send the confirmation email/);
  assert.doesNotMatch(JSON.stringify(res.body), /example\.com|validation_error/);
});

test("notes: the invitation and then the one-time code, which opens the note", async () => {
  const api = request(h.app);
  const note = await api.post("/api/v1/notes").set(h.auth("owner")).send({ title: "Trip plan", content: "<p>Hi</p>" });
  assert.equal(note.status, 201, JSON.stringify(note.body));
  const shared = await api.post("/api/v1/shares").set(h.auth("owner"))
    .send({ noteId: note.body.data._id, access: "restricted", permission: "view", recipients: ["guest@example.org"] });
  assert.ok(shared.status < 300, JSON.stringify(shared.body));
  const invitation = await nextMessage();
  assert.equal(invitation.to, "guest@example.org");
  assert.match(invitation.subject, /shared "Trip plan" with you/);
  const token = /href="[^"]*\/([^"/]+)"/.exec(invitation.html)[1];

  assert.equal((await api.post(`/api/v1/shares/public/${token}/request-code`).send({ email: "guest@example.org" })).status, 200);
  const codeEmail = await nextMessage(2);
  assert.equal(codeEmail.to, "guest@example.org");
  const verified = await api.post(`/api/v1/shares/public/${token}/verify`)
    .send({ email: "guest@example.org", code: sixDigits(codeEmail.html) });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
});

test("Split & Settle: an invite email goes out, and a refusal reaches the outbox for a retry", async () => {
  const { HANDLERS } = require("../src/services/split/outbox.service");
  const [group, member, inviter] = Array.from({ length: 3 }, () => new mongoose.Types.ObjectId());
  await mongoose.connection.collection("split_groups").insertOne({
    _id: group, name: "Goa",
    members: [
      { _id: inviter, displayName: "Asha", status: "active" },
      { _id: member, displayName: "Ravi", status: "active", email: "ravi@example.org" },
    ],
  });
  const job = { payload: { kind: "invite", group, member, byMember: inviter, token: "abc" } };
  await HANDLERS.email(job);
  const message = await nextMessage();
  assert.deepEqual([message.to, message.subject], ["ravi@example.org", 'You\'re invited to "Goa" on Daily Routine']);
  assert.match(message.html, /\/split\/invite\/abc"/);

  resend.fail({ status: 500, name: "application_error", message: "failed for ravi@example.org" });
  await assert.rejects(HANDLERS.email(job), (error) => error.responseCode === 500 && !error.message.includes("ravi@"));
});
