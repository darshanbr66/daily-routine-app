/**
 * Forgot / reset password, end to end: the real app, an in-memory
 * MongoDB, and the real mailer delivering to a local SMTP server.
 */
require("./helpers/isolation");

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"; // local SMTP test certificate
process.removeAllListeners("warning");
// Requests carry X-Forwarded-For so each test gets its own client IP
// and the per-IP limits can be tested in isolation
process.env.TRUST_PROXY = "1";
process.env.CLIENT_URL = "https://app.example.com/"; // trailing slash on purpose

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const { MongoMemoryServer } = require("mongodb-memory-server");
const request = require("supertest");
const mongoose = require("mongoose");

const { assertLocalDatabase } = require("./helpers/isolation");
const { startSmtpServer, decodeBody } = require("./helpers/smtpServer");
const { VALID, INVALID, MULTIPLE } = require("./helpers/emailCases");

const PASSWORD = "Password123!";
const NEW_PASSWORD = "BrandNew456!";
const GENERIC = /If an account exists for that email/;

let mongod;
let smtp;
let app;
let User;
let ipCounter = 0;
const errorLog = [];
const originalError = console.error;

const fromNewIp = () => `203.0.113.${(ipCounter += 1)}`;
const post = (path, body, ip = fromNewIp()) =>
  request(app).post(`/api/v1${path}`).set("X-Forwarded-For", ip).send(body);

const useSmtp = (pass) => {
  Object.assign(process.env, {
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(smtp.port),
    SMTP_USER: "login@smtp-brevo.com",
    SMTP_PASS: pass,
    MAIL_FROM: "no-reply@example.com",
    MAIL_FROM_NAME: "Daily Routine",
  });
};

const register = async (email) => {
  const res = await post("/auth/register", {
    firstName: "Dee <b>",
    lastName: "Bee",
    email,
    password: PASSWORD,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res;
};

const waitFor = async (check, timeoutMs = 5000) => {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting.");
    await new Promise((r) => setTimeout(r, 25));
  }
};

const mailsTo = (email) => smtp.messages.filter((m) => m.to.includes(email));

const resetLinkFor = async (email) => {
  await waitFor(() => mailsTo(email).length > 0);
  const body = decodeBody(mailsTo(email).at(-1).raw);
  const match = body.match(/href="([^"]+)"/);
  assert.ok(match, "the email contains a link");
  return match[1];
};

const tokenFromLink = (link) => link.split("/reset-password/")[1];

before(async () => {
  smtp = await startSmtpServer({
    mode: "starttls",
    user: "login@smtp-brevo.com",
    pass: "xsmtpsib-correct",
  });
  useSmtp("xsmtpsib-correct");

  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assertLocalDatabase(uri);
  await mongoose.connect(uri);

  app = require("../src/app");
  User = require("../src/models/User");

  console.error = (...args) => {
    errorLog.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
});

after(async () => {
  console.error = originalError;
  await mongoose.disconnect();
  await mongod?.stop();
  await smtp?.close();
});

beforeEach(() => useSmtp("xsmtpsib-correct"));

describe("registration email", () => {
  const attempt = (email) => post("/auth/register", { firstName: "Dee", lastName: "Bee", email, password: PASSWORD });

  test("valid addresses register, sign in and are stored trimmed in lower case", async () => {
    for (const email of VALID) {
      const res = await attempt(`  ${email.toUpperCase()} `);
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.user.email, email);
      assert.equal((await post("/auth/login", { email: ` ${email.toUpperCase()}`, password: PASSWORD })).status, 200);
    }
    const again = await attempt(VALID[0].toUpperCase());
    assert.equal(again.status, 409, "the same address in another case is the same account");
  });

  test("invalid, missing and multiple addresses: 400, and no account or session", async () => {
    const before = await User.countDocuments();
    for (const email of [...INVALID, ...MULTIPLE, undefined, null, 42, ["a@example.com"], { $ne: null }]) {
      const res = await attempt(email);
      assert.equal(res.status, 400, JSON.stringify(email));
      assert.equal(res.body.message, "Enter a valid email address.");
      assert.equal(res.headers["set-cookie"], undefined);
    }
    assert.equal(await User.countDocuments(), before);
  });

  test("an older account with such an email can still sign in, but is never emailed", async () => {
    await register("legacy@example.com");
    const { password } = await User.findOne({ email: "legacy@example.com" }).lean();
    const sent = smtp.messages.length;
    for (const email of MULTIPLE.filter((e) => e === e.trim().toLowerCase())) {
      await User.collection.insertOne({ firstName: "Old", email, password, status: "active", role: "user" });
      assert.equal((await post("/auth/login", { email, password: PASSWORD })).status, 200, email);
      assert.equal((await post("/auth/forgot-password", { email })).status, 400, email);
    }
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(smtp.messages.length, sent);
  });

  test("a sign-in without a usable email is a plain 401", async () => {
    for (const email of [undefined, 42, { $ne: null }]) {
      assert.equal((await post("/auth/login", { email, password: PASSWORD })).status, 401);
    }
  });
});

describe("forgot password", () => {
  test("registered email: 200, an email with a working link to the frontend", async () => {
    await register("known@example.com");
    const res = await post("/auth/forgot-password", { email: "  Known@Example.com " });
    assert.equal(res.status, 200);
    assert.match(res.body.message, GENERIC);

    const link = await resetLinkFor("known@example.com");
    assert.match(link, /^https:\/\/app\.example\.com\/reset-password\/[a-f0-9]{64}$/);

    const mailRaw = decodeBody(mailsTo("known@example.com").at(-1).raw);
    assert.match(mailRaw, /From: "?Daily Routine"? <no-reply@example\.com>/);
    assert.match(mailRaw, /Subject: Reset Password/);
    assert.ok(mailRaw.includes("Dee &lt;b&gt;"), "name is escaped in the email");

    // Only a hash of the token is stored, valid for 15 minutes
    const user = await User.findOne({ email: "known@example.com" }).lean();
    const token = tokenFromLink(link);
    assert.notEqual(user.resetPasswordToken, token);
    assert.equal(user.resetPasswordToken, crypto.createHash("sha256").update(token).digest("hex"));
    const ttl = user.resetPasswordExpires.getTime() - Date.now();
    assert.ok(ttl > 14 * 60 * 1000 && ttl <= 15 * 60 * 1000, String(ttl));
  });

  test("unknown email: the same 200 response, no email, nothing stored", async () => {
    const before = smtp.messages.length;
    const known = await post("/auth/forgot-password", { email: "known@example.com" });
    const unknown = await post("/auth/forgot-password", { email: "nobody@example.com" });
    assert.equal(unknown.status, known.status);
    assert.deepEqual(unknown.body, known.body);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(mailsTo("nobody@example.com").length, 0);
    assert.ok(smtp.messages.length - before <= 1);
  });

  test("missing or malformed email: 400 with a clear message", async () => {
    for (const body of [{}, { email: "" }, { email: "not-an-email" }, { email: 42 }]) {
      const res = await post("/auth/forgot-password", body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.message, "Enter a valid email address.");
    }
  });

  test("a second request within a minute sends no second email (same response)", async () => {
    await register("cooldown@example.com");
    const first = await post("/auth/forgot-password", { email: "cooldown@example.com" });
    await resetLinkFor("cooldown@example.com");
    const second = await post("/auth/forgot-password", { email: "cooldown@example.com" });
    assert.deepEqual(second.body, first.body);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(mailsTo("cooldown@example.com").length, 1);
  });

  test("disabled account: same response, no email", async () => {
    await register("blocked-reset@example.com");
    await User.collection.updateOne({ email: "blocked-reset@example.com" }, { $set: { status: "blocked" } });
    const res = await post("/auth/forgot-password", { email: "blocked-reset@example.com" });
    assert.equal(res.status, 200);
    assert.match(res.body.message, GENERIC);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(mailsTo("blocked-reset@example.com").length, 0);
  });

  test("SMTP failure: same 200 response, token cleared, safe log entry", async () => {
    await register("smtp-fail@example.com");
    const badKey = "xsmtpsib-" + "z".repeat(60);
    useSmtp(badKey);
    errorLog.length = 0;

    const res = await post("/auth/forgot-password", { email: "smtp-fail@example.com" });
    assert.equal(res.status, 200);
    assert.match(res.body.message, GENERIC);

    await waitFor(async () => {
      const u = await User.findOne({ email: "smtp-fail@example.com" }).lean();
      return u.resetPasswordToken === null && errorLog.some((l) => l.includes("Password reset email failed"));
    });
    const entry = errorLog.find((l) => l.includes("Password reset email failed"));
    assert.match(entry, /EAUTH/);
    assert.match(entry, /535/);
    assert.ok(!entry.includes(badKey), "no SMTP key in the log");
    assert.ok(!/[a-f0-9]{64}/.test(entry), "no reset token in the log");
    assert.equal(mailsTo("smtp-fail@example.com").length, 0);
  });

  test("email not configured: same 200 response, logged as EMAIL_NOT_CONFIGURED", async () => {
    await register("noconfig@example.com");
    delete process.env.SMTP_PASS;
    errorLog.length = 0;
    const res = await post("/auth/forgot-password", { email: "noconfig@example.com" });
    assert.equal(res.status, 200);
    await waitFor(() => errorLog.some((l) => l.includes("EMAIL_NOT_CONFIGURED")));
  });
});

describe("reset password", () => {
  const requestLink = async (email) => {
    await register(email);
    await post("/auth/forgot-password", { email });
    return tokenFromLink(await resetLinkFor(email));
  };

  test("valid link: password changed, sessions ended, link works only once", async () => {
    const email = "complete@example.com";
    const token = await requestLink(email);
    const login = await post("/auth/login", { email, password: PASSWORD });
    const cookie = login.headers["set-cookie"].find((c) => c.startsWith("refreshToken=")).split(";")[0];

    const res = await post(`/auth/reset-password/${token}`, { password: NEW_PASSWORD });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.match(res.body.message, /Password reset successfully/);

    assert.equal((await post("/auth/login", { email, password: PASSWORD })).status, 401);
    assert.equal((await post("/auth/login", { email, password: NEW_PASSWORD })).status, 200);
    const refresh = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie);
    assert.equal(refresh.status, 401, "existing sessions were signed out");

    const again = await post(`/auth/reset-password/${token}`, { password: "Another789!" });
    assert.equal(again.status, 400);
    assert.match(again.body.message, /invalid or has expired/);
  });

  test("the same link submitted twice at once: exactly one succeeds", async () => {
    const token = await requestLink("race@example.com");
    const results = await Promise.all([
      post(`/auth/reset-password/${token}`, { password: "RaceOne111!" }),
      post(`/auth/reset-password/${token}`, { password: "RaceTwo222!" }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
  });

  test("expired link: 400, password unchanged", async () => {
    const email = "expired@example.com";
    const token = await requestLink(email);
    await User.collection.updateOne({ email }, { $set: { resetPasswordExpires: new Date(Date.now() - 1000) } });
    const res = await post(`/auth/reset-password/${token}`, { password: NEW_PASSWORD });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /invalid or has expired/);
    assert.equal((await post("/auth/login", { email, password: PASSWORD })).status, 200);
  });

  test("invalid links: 400, never 500", async () => {
    const random = crypto.randomBytes(32).toString("hex");
    for (const token of [random, "abc", "Z".repeat(64), "%00"]) {
      const res = await post(`/auth/reset-password/${token}`, { password: NEW_PASSWORD });
      assert.equal(res.status, 400, token);
      assert.match(res.body.message, /invalid or has expired/);
    }
  });

  test("too-short or missing password: 400, and the link stays usable", async () => {
    const token = await requestLink("short@example.com");
    for (const body of [{}, { password: "short" }, { password: 12345678 }]) {
      const res = await post(`/auth/reset-password/${token}`, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.message, /at least 8 characters/);
    }
    const ok = await post(`/auth/reset-password/${token}`, { password: NEW_PASSWORD });
    assert.equal(ok.status, 200);
  });
});

describe("per-IP limits", () => {
  test("forgot password: 5 requests per IP per 15 minutes, same message for any email", async () => {
    const ip = "198.51.100.7";
    for (let i = 0; i < 5; i += 1) {
      const res = await post("/auth/forgot-password", { email: `limit${i}@example.com` }, ip);
      assert.equal(res.status, 200);
    }
    const known = await post("/auth/forgot-password", { email: "known@example.com" }, ip);
    const unknown = await post("/auth/forgot-password", { email: "x@example.com" }, ip);
    assert.equal(known.status, 429);
    assert.deepEqual(known.body, unknown.body);
    // Other clients are unaffected
    assert.equal((await post("/auth/forgot-password", { email: "x@example.com" })).status, 200);
  });

  test("reset password: 10 attempts per IP per 15 minutes", async () => {
    const ip = "198.51.100.8";
    const bad = crypto.randomBytes(32).toString("hex");
    for (let i = 0; i < 10; i += 1) {
      assert.equal((await post(`/auth/reset-password/${bad}`, { password: NEW_PASSWORD }, ip)).status, 400);
    }
    assert.equal((await post(`/auth/reset-password/${bad}`, { password: NEW_PASSWORD }, ip)).status, 429);
  });
});
