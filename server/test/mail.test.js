/**
 * Email transport: both provider setups (Brevo-style STARTTLS and
 * Resend-style implicit TLS) against a real local SMTP server, plus
 * configuration and failure handling.
 */
require("./helpers/isolation");

// smtp-server's test certificate is self-signed (this process only)
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
process.removeAllListeners("warning");

const { test, describe, after } = require("node:test");
const assert = require("node:assert/strict");

const { startSmtpServer } = require("./helpers/smtpServer");
const mail = require("../src/config/mail");
const { INVALID, MULTIPLE } = require("./helpers/emailCases");

const servers = [];
after(() => Promise.all(servers.map((s) => s.close())));

const configure = (vars) => {
  for (const key of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_SECURE", "MAIL_FROM", "MAIL_FROM_NAME"]) {
    delete process.env[key];
  }
  Object.assign(process.env, vars);
};

const message = { to: "someone@example.com", subject: "Hello", html: "<p>Hi</p>" };

describe("TLS mode", () => {
  test("port 465 uses implicit TLS, 587 and others STARTTLS; SMTP_SECURE overrides", () => {
    configure({ SMTP_HOST: "smtp.example.com", SMTP_PORT: "465" });
    assert.equal(mail.transportOptions().secure, true);
    configure({ SMTP_HOST: "smtp.example.com", SMTP_PORT: "587" });
    assert.equal(mail.transportOptions().secure, false);
    configure({ SMTP_HOST: "smtp.example.com", SMTP_PORT: "2465", SMTP_SECURE: "true" });
    assert.equal(mail.transportOptions().secure, true);
    configure({ SMTP_HOST: "smtp.example.com", SMTP_PORT: "465", SMTP_SECURE: "false" });
    assert.equal(mail.transportOptions().secure, false);
  });
});

describe("Brevo-style SMTP (STARTTLS)", () => {
  test("authenticates over STARTTLS and delivers with the configured sender", async () => {
    const smtp = await startSmtpServer({ mode: "starttls", user: "login@smtp-brevo.com", pass: "xsmtpsib-test-key" });
    servers.push(smtp);
    configure({
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(smtp.port),
      SMTP_USER: "login@smtp-brevo.com",
      SMTP_PASS: "xsmtpsib-test-key",
      MAIL_FROM: "no-reply@example.com",
      MAIL_FROM_NAME: "Daily Routine",
    });

    await mail.sendEmail(message);

    assert.equal(smtp.messages.length, 1);
    const [sent] = smtp.messages;
    assert.equal(sent.secure, true, "upgraded to TLS before authenticating");
    assert.equal(sent.user, "login@smtp-brevo.com");
    assert.equal(sent.from, "no-reply@example.com");
    assert.deepEqual(sent.to, ["someone@example.com"]);
    assert.match(sent.raw, /From: "?Daily Routine"? <no-reply@example\.com>/);
    assert.match(sent.raw, /Subject: Hello/);
  });

  test("a rejected SMTP key fails with EAUTH 535, and the log entry holds no secret", async () => {
    const smtp = await startSmtpServer({ mode: "starttls", user: "login@smtp-brevo.com", pass: "xsmtpsib-the-right-key" });
    servers.push(smtp);
    const wrongKey = "xsmtpsib-" + "a".repeat(64);
    configure({
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(smtp.port),
      SMTP_USER: "login@smtp-brevo.com",
      SMTP_PASS: wrongKey,
      MAIL_FROM: "no-reply@example.com",
    });

    const error = await mail.sendEmail(message).then(
      () => assert.fail("should have failed"),
      (e) => e
    );
    const described = mail.describeMailError(error);
    assert.equal(described.code, "EAUTH");
    assert.equal(described.responseCode, 535);
    assert.ok(!JSON.stringify(described).includes(wrongKey));
    assert.equal(smtp.messages.length, 0);
  });
});

describe("recipient", () => {
  test("only one plain address is ever sent to; lists, objects and headers are refused", async () => {
    const smtp = await startSmtpServer({ mode: "starttls", user: "u", pass: "p" });
    servers.push(smtp);
    configure({ SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port), SMTP_USER: "u", SMTP_PASS: "p", MAIL_FROM: "no-reply@example.com" });

    for (const to of [...INVALID, ...MULTIPLE, undefined, null, ["a@example.com", "b@example.com"], { address: "a@example.com" }]) {
      await assert.rejects(mail.sendEmail({ ...message, to }), { code: "EENVELOPE" }, JSON.stringify(to));
    }
    assert.equal(smtp.messages.length, 0);
    await mail.sendEmail(message);
    assert.deepEqual(smtp.messages.map((m) => m.to), [["someone@example.com"]]);
  });
});

describe("Resend-style SMTP (implicit TLS)", () => {
  test("authenticates as 'resend' with an API key over TLS and delivers", async () => {
    const smtp = await startSmtpServer({ mode: "tls", user: "resend", pass: "re_test_key" });
    servers.push(smtp);
    configure({
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(smtp.port),
      // A test port can't be 465, so state the TLS mode explicitly
      SMTP_SECURE: "true",
      SMTP_USER: "resend",
      SMTP_PASS: "re_test_key",
      MAIL_FROM: "no-reply@mail.example.com",
      MAIL_FROM_NAME: "Daily Routine",
    });

    await mail.sendEmail(message);

    assert.equal(smtp.messages.length, 1);
    assert.equal(smtp.messages[0].secure, true);
    assert.equal(smtp.messages[0].user, "resend");
    assert.equal(smtp.messages[0].from, "no-reply@mail.example.com");
  });

  test("STARTTLS settings against an implicit-TLS port fail fast instead of hanging", async () => {
    const smtp = await startSmtpServer({ mode: "tls", user: "resend", pass: "re_test_key" });
    servers.push(smtp);
    configure({
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(smtp.port),
      SMTP_SECURE: "false",
      SMTP_USER: "resend",
      SMTP_PASS: "re_test_key",
      MAIL_FROM: "no-reply@mail.example.com",
    });
    const started = Date.now();
    await assert.rejects(mail.sendEmail(message));
    assert.ok(Date.now() - started < 20_000);
  });
});

describe("configuration errors", () => {
  test("missing settings fail with EMAIL_NOT_CONFIGURED naming the variables", async () => {
    configure({ SMTP_HOST: "127.0.0.1", SMTP_PORT: "2525" });
    const error = await mail.sendEmail(message).catch((e) => e);
    assert.equal(error.code, "EMAIL_NOT_CONFIGURED");
    assert.match(error.message, /SMTP_USER, SMTP_PASS, MAIL_FROM/);
  });

  test("an unreachable host fails quickly with a connection error", async () => {
    configure({
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: "9",
      SMTP_USER: "u",
      SMTP_PASS: "p",
      MAIL_FROM: "no-reply@example.com",
    });
    const error = await mail.sendEmail(message).catch((e) => e);
    assert.ok(["ECONNECTION", "ESOCKET", "ECONNREFUSED"].includes(error.code), error.code);
  });

  test("describeMailError masks long token-like strings a provider might echo", () => {
    const described = mail.describeMailError({
      code: "EENVELOPE",
      responseCode: 550,
      response: "550 rejected for key re_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
    });
    assert.equal(described.responseCode, 550);
    assert.match(described.message, /<redacted>/);
    assert.ok(!described.message.includes("ABCDEFGHIJKLMNOPQRSTUVWXYZ"));
  });
});
