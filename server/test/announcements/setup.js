/** Announcements with sending switched on, against a stand-in for Resend. */
const { createHarness } = require("../admin/harness");
const { startFakeResend, KEY } = require("../helpers/fakeResend");

const enableSending = () =>
  Object.assign(process.env, {
    ANNOUNCEMENTS_ENABLED: "true",
    ANNOUNCEMENT_SENDER_DOMAIN: "mail.example.org",
    MAIL_FROM: "news@mail.example.org",
    RESEND_API_KEY: KEY,
  });

const disableSending = () => {
  for (const key of ["ANNOUNCEMENTS_ENABLED", "ANNOUNCEMENT_SENDER_DOMAIN", "MAIL_FROM", "RESEND_API_KEY", "ANNOUNCEMENT_HOURLY_LIMIT", "ANNOUNCEMENT_DAILY_LIMIT"]) {
    delete process.env[key];
  }
};

const CONTENT = {
  subject: "What's new",
  preheader: "Three improvements",
  blocks: [
    { type: "heading", text: "Hello <there>" },
    { type: "text", html: "<p>Good <strong>news</strong></p>" },
    { type: "button", label: "Open", url: "https://example.org/new?a=1&b=2" },
  ],
};

module.exports = { createHarness, startFakeResend, enableSending, disableSending, CONTENT };
