/** The mailer: what it asks Resend to send, and how failures come back. */
require("./helpers/isolation");

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { startFakeResend, KEY } = require("./helpers/fakeResend");
const { VALID, INVALID, MULTIPLE } = require("./helpers/emailCases");
const mail = require("../src/config/mail");

let resend;
before(() => { resend = startFakeResend(); });
after(() => resend.stop());
beforeEach(() => {
  resend.reset();
  resend.messages.length = 0;
  resend.requests = 0;
  configure({ RESEND_API_KEY: KEY, MAIL_FROM: "no-reply@example.com" });
});

const configure = (vars) => {
  for (const key of ["RESEND_API_KEY", "MAIL_FROM", "MAIL_FROM_NAME", "MAIL_REPLY_TO"]) delete process.env[key];
  Object.assign(process.env, vars);
};
const message = { to: "someone@example.com", subject: "Hello", html: "<p>Hi</p>" };
const failure = (props) => mail.sendEmail({ ...message, ...props }).then(() => assert.fail("should have failed"), (e) => e);

test("sends HTML and plain text from the configured sender, and returns Resend's id", async () => {
  process.env.MAIL_FROM_NAME = 'Daily "Routine"\r\n';
  assert.deepEqual(await mail.sendEmail({ ...message, text: "Hi" }), { id: "email-1" });
  assert.deepEqual(resend.messages, [{
    from: '"Daily Routine" <no-reply@example.com>', to: "someone@example.com",
    subject: "Hello", html: "<p>Hi</p>", text: "Hi", idempotencyKey: null,
  }]);
  delete process.env.MAIL_FROM_NAME;
  await mail.sendEmail(message);
  assert.equal(resend.messages[1].from, "no-reply@example.com");
});

test("reply-to: the default, or the email's own", async () => {
  process.env.MAIL_REPLY_TO = "help@example.com";
  await mail.sendEmail(message);
  await mail.sendEmail({ ...message, replyTo: "owner@example.com" });
  assert.deepEqual(resend.messages.map((m) => m.reply_to), ["help@example.com", "owner@example.com"]);
  assert.equal((await failure({ replyTo: "a@example.com, b@example.com" })).code, "EMAIL_NOT_CONFIGURED");
});

test("extra headers are passed on, but can't change the sender or recipients", async () => {
  const headers = { "List-Unsubscribe": "<https://app.example.com/unsubscribe>" };
  await mail.sendEmail({ ...message, headers });
  assert.deepEqual(resend.messages[0].headers, headers);
  for (const bad of [{ Bcc: "x@example.com" }, { "reply-to": "x@example.com" }, { "X-A": "1\r\nBcc: x@example.com" }, { "X A": "1" }, { "X-A": 1 }]) {
    assert.equal((await failure({ headers: bad })).code, "EHEADER");
  }
  assert.equal(resend.requests, 1);
});

test("line breaks in a subject become spaces", async () => {
  await mail.sendEmail({ ...message, subject: 'Asha shared "a\r\n b" with you' });
  assert.equal(resend.messages[0].subject, 'Asha shared "a b" with you');
});

test("only one plain address is ever sent to; lists, objects and headers are refused", async () => {
  for (const to of [...INVALID, ...MULTIPLE, undefined, null, ["a@example.com", "b@example.com"], { address: "a@example.com" }]) {
    assert.equal((await failure({ to })).code, "EENVELOPE", JSON.stringify(to));
  }
  assert.equal(resend.requests, 0);
  for (const to of VALID) await mail.sendEmail({ ...message, to });
  assert.deepEqual(resend.messages.map((m) => m.to), VALID);
});

test("missing or unusable settings fail before any request, naming the variables", async () => {
  configure({});
  const error = await failure();
  assert.equal(error.code, "EMAIL_NOT_CONFIGURED");
  assert.match(error.message, /RESEND_API_KEY, MAIL_FROM/);
  configure({ RESEND_API_KEY: KEY, MAIL_FROM: "a@example.com, b@example.com" });
  assert.equal((await failure()).code, "EMAIL_NOT_CONFIGURED");
  assert.equal(resend.requests, 0);
});

test("a refused key fails with 401 and appears nowhere in the error", async () => {
  const wrong = `re_${"a".repeat(12)}_${"b".repeat(12)}`;
  process.env.RESEND_API_KEY = wrong;
  const error = await failure();
  assert.deepEqual([error.code, error.responseCode], ["validation_error", 401]);
  assert.ok(!(JSON.stringify(error) + error.message + error.stack).includes(wrong));
});

test("what Resend repeats back is masked, in the error itself too", async () => {
  resend.fail({ status: 403, name: "validation_error", message: "You can only send testing emails to your own email address (owner@example.com). Key re_abc_123." });
  const error = await failure();
  for (const text of [error.message, JSON.stringify(mail.describeMailError(error))]) {
    assert.match(text, /testing emails to your own email address \(<email>\)/);
    assert.doesNotMatch(text, /owner@|re_abc/);
  }
});

test("the per-second limit is waited out; a used-up quota and other errors aren't retried", async () => {
  resend.fail({ status: 429, name: "rate_limit_exceeded", retryAfter: 0.01 }, { status: 429, name: "rate_limit_exceeded", retryAfter: 0.01 });
  await mail.sendEmail(message);
  assert.deepEqual([resend.requests, resend.messages.length], [3, 1]);

  for (const [status, name] of [[429, "daily_quota_exceeded"], [422, "invalid_parameter"], [500, "application_error"]]) {
    resend.requests = 0;
    resend.fail({ status, name });
    assert.deepEqual([(await failure()).code, resend.requests], [name, 1]);
  }

  resend.requests = 0;
  resend.failAlways({ status: 429, name: "rate_limit_exceeded", retryAfter: 0.01 });
  assert.equal((await failure()).code, "rate_limit_exceeded");
  assert.equal(resend.requests, 4);
});

test("network errors keep their code; an answer that isn't JSON keeps its status", async () => {
  resend.fail(resend.networkError("ECONNREFUSED", "connect"));
  const error = await failure();
  assert.deepEqual([error.code, error.syscall, error.responseCode], ["ECONNREFUSED", "connect", undefined]);
  resend.fail(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
  assert.equal((await failure()).code, "ETIMEDOUT");

  const fake = globalThis.fetch;
  globalThis.fetch = async () => new Response("<html>", { status: 502 });
  try {
    assert.deepEqual([(await failure()).code, (await failure()).responseCode], ["HTTP_502", 502]);
  } finally {
    globalThis.fetch = fake;
  }
});

test("the same idempotency key never sends twice", async () => {
  await mail.sendEmail({ ...message, idempotencyKey: "a/1" });
  await mail.sendEmail({ ...message, idempotencyKey: "a/1" });
  assert.equal(resend.messages.length, 1);
});

test("nothing in the app sends email any other way", () => {
  const root = path.join(__dirname, "..");
  const files = ["src", "scripts"].flatMap((dir) =>
    fs.readdirSync(path.join(root, dir), { recursive: true }).filter((f) => f.endsWith(".js")).map((f) => path.join(root, dir, f)));
  assert.ok(files.length > 50);
  for (const file of [...files, path.join(root, "package.json")]) {
    const source = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(source, /nodemailer|brevo|smtp/i, file);
    if (!file.endsWith("mail.js")) assert.doesNotMatch(source, /api\.resend\.com|RESEND_API_KEY/, file);
  }
});
