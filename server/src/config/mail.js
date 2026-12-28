const nodemailer = require("nodemailer");

const { isValidEmail } = require("../utils/email");

/**
 * Outgoing email over SMTP. Works with any SMTP provider, set in .env:
 *
 *   Brevo:  SMTP_HOST=smtp-relay.brevo.com  SMTP_PORT=587
 *           SMTP_USER=<login>@smtp-brevo.com  SMTP_PASS=<SMTP key, xsmtpsib-...>
 *   Resend: SMTP_HOST=smtp.resend.com  SMTP_PORT=465 (or 587)
 *           SMTP_USER=resend  SMTP_PASS=<API key, re_...>
 *
 *   MAIL_FROM must be an address the provider accepts: a verified
 *   sender (Brevo) or an address on a verified domain (Resend).
 *
 * TLS: port 465 uses implicit TLS, other ports upgrade with STARTTLS.
 * SMTP_SECURE=true|false overrides this.
 */
const REQUIRED = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "MAIL_FROM"];

// Rebuilt if the SMTP settings change (e.g. between test configurations)
let transporter = null;
let transporterKey = "";

const mailConfigError = (missing) => {
  const error = new Error(
    `Email is not configured: missing ${missing.join(", ")}.`
  );
  error.code = "EMAIL_NOT_CONFIGURED";
  return error;
};

/** SMTP options from the environment (no connection is made). */
const transportOptions = () => {
  const port = Number(process.env.SMTP_PORT);
  const secure = process.env.SMTP_SECURE
    ? process.env.SMTP_SECURE === "true"
    : port === 465;

  return {
    host: process.env.SMTP_HOST,
    port,
    secure,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    // Fail in seconds, not minutes, when the host is unreachable
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  };
};

const getTransporter = () => {
  const missing = REQUIRED.filter((key) => !process.env[key]);
  if (missing.length) throw mailConfigError(missing);

  const options = transportOptions();
  const key = [
    options.host,
    options.port,
    options.secure,
    options.auth.user,
    options.auth.pass,
  ].join("|");

  if (!transporter || key !== transporterKey) {
    transporterKey = key;
    transporter = nodemailer.createTransport(options);
  }

  return transporter;
};

const fromAddress = () => {
  const name = (process.env.MAIL_FROM_NAME || "").replace(/["\r\n]/g, "");
  return name
    ? `"${name}" <${process.env.MAIL_FROM}>`
    : process.env.MAIL_FROM;
};

const recipientError = () => {
  const error = new Error("The recipient must be exactly one email address.");
  // nodemailer's own code for an unusable recipient
  error.code = "EENVELOPE";
  return error;
};

/**
 * One message to one person. Every email the app sends goes through here,
 * so a stored value that names several recipients can't reach any of them.
 */
const sendEmail = async ({ to, subject, html, text }) => {
  if (!isValidEmail(to)) throw recipientError();

  return getTransporter().sendMail({
    from: fromAddress(),
    to,
    subject,
    html,
    text,
  });
};

/**
 * What went wrong, safe to log: the provider's error code and reply,
 * never credentials. Long token-like strings are masked in case a
 * provider echoes a key.
 */
const describeMailError = (error) => ({
  code: error?.code,
  responseCode: error?.responseCode,
  command: error?.command,
  message: String(error?.response || error?.message || error)
    .replace(/[A-Za-z0-9+/=_-]{24,}/g, "<redacted>")
    .slice(0, 300),
});

module.exports = {
  sendEmail,
  describeMailError,
  transportOptions,
};
