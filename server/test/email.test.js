/** The email address rule, and that the mailer reads what we accept as one recipient. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");

const { normalizeEmail, isValidEmail } = require("../src/utils/email");
const { VALID, INVALID, MULTIPLE } = require("./helpers/emailCases");

test("valid addresses are accepted, and the mailer sends to exactly that one", async () => {
  const transport = nodemailer.createTransport({ jsonTransport: true });
  for (const email of VALID) {
    assert.equal(isValidEmail(email), true, email);
    const { envelope } = await transport.sendMail({ from: "f@example.com", to: email, text: "x" });
    assert.deepEqual(envelope.to, [email]);
  }
});

test("invalid addresses and anything naming several recipients are refused", () => {
  for (const email of [...INVALID, ...MULTIPLE]) {
    assert.equal(isValidEmail(email), false, JSON.stringify(email));
    // Tidying the input must not turn it into an accepted address
    assert.equal(isValidEmail(normalizeEmail(email)), false, JSON.stringify(email));
  }
});

test("normalizing trims and lower-cases text, and nothing else counts as an address", () => {
  assert.equal(normalizeEmail("  Asha.K@Example.COM \n"), "asha.k@example.com");
  for (const value of [undefined, null, 42, {}, ["a@example.com"]]) assert.equal(normalizeEmail(value), "");
});

test("very long input is refused quickly", () => {
  const started = Date.now();
  for (const email of [`${"a.".repeat(50000)}@example.com`, `a@${"a-".repeat(50000)}`, `a@${"a.".repeat(125)}!`]) {
    assert.equal(isValidEmail(email), false);
  }
  assert.ok(Date.now() - started < 200);
});
