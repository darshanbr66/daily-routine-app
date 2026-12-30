const { isValidEmail } = require("../utils/email");

/**
 * Outgoing email through Resend's HTTP API (https://resend.com/docs). Every
 * email the app sends goes through sendEmail. Set in .env:
 *
 *   RESEND_API_KEY  re_... (a key with "sending access" is enough)
 *   MAIL_FROM       an address on a domain verified in Resend
 *   MAIL_FROM_NAME  optional: the sender's name
 *   MAIL_REPLY_TO   optional: where replies go, unless an email says otherwise
 *
 * The API is called directly rather than through Resend's SDK: the SDK
 * reports every network failure the same way, and the savings reminders
 * must know whether an email may have been accepted before trying again.
 */
const API_URL = "https://api.resend.com";
const REQUIRED = ["RESEND_API_KEY", "MAIL_FROM"];

const TIMEOUT_MS = 30_000;

// Resend allows a number of requests a second for the whole account
const RATE_LIMIT_TRIES = 4;
const RATE_LIMIT_WAIT_MS = 1000;
const RATE_LIMIT_MAX_WAIT_MS = 5000;

const mailError = (code, message, extra) =>
  Object.assign(new Error(message), { code, ...extra });

/** Without keys, tokens or addresses a provider might repeat back. */
const maskText = (text) =>
  String(text)
    .replace(/[^\s<>()"'`,;:]+@[^\s<>()"'`,;:]+/g, "<email>")
    .replace(/\bre_[A-Za-z0-9_]+/g, "<redacted>")
    .replace(/[A-Za-z0-9+/=_-]{24,}/g, "<redacted>")
    .slice(0, 300);

const configError = (message) => mailError("EMAIL_NOT_CONFIGURED", message);

const senderFields = (replyTo = process.env.MAIL_REPLY_TO) => {
  const missing = REQUIRED.filter((key) => !process.env[key]);
  if (missing.length) {
    throw configError(`Email is not configured: missing ${missing.join(", ")}.`);
  }

  const address = process.env.MAIL_FROM.trim();
  if (!isValidEmail(address)) {
    throw configError("MAIL_FROM must be exactly one plain email address.");
  }
  if (replyTo && !isValidEmail(replyTo)) {
    throw configError("The reply-to must be exactly one plain email address.");
  }

  const name = (process.env.MAIL_FROM_NAME || "").replace(/["\\<>\r\n]/g, "").trim();
  return {
    from: name ? `"${name}" <${address}>` : address,
    ...(replyTo ? { reply_to: replyTo } : {}),
  };
};

// Who an email is from and to is never set through extra headers
const RESERVED_HEADERS = /^(from|sender|to|cc|bcc|reply-to|subject)$/i;

const checkHeaders = (headers) => {
  for (const [name, value] of Object.entries(headers)) {
    if (
      !/^[A-Za-z0-9-]+$/.test(name) ||
      RESERVED_HEADERS.test(name) ||
      typeof value !== "string" ||
      /[\r\n]/.test(value)
    ) {
      throw mailError("EHEADER", `The email header ${maskText(name)} can't be set.`);
    }
  }
};

/**
 * One request to Resend. Errors carry `code` (Resend's error name, or the
 * network error) and `responseCode` (the HTTP status, if there was one).
 */
const resendRequest = async (method, path, { body, headers } = {}) => {
  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        // Resend refuses requests without one
        "User-Agent": "node",
        ...headers,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    // fetch hides the network error in `cause`
    const code = error.cause?.code ?? (error.name === "TimeoutError" ? "ETIMEDOUT" : "ENETWORK");
    throw mailError(code, `Resend could not be reached (${code}).`, {
      syscall: error.cause?.syscall,
    });
  }

  // The status alone says whether it was accepted, even if the body is cut off
  const answer = await response.json().catch(() => null);
  if (response.ok) return answer ?? {};

  throw mailError(
    typeof answer?.name === "string" ? answer.name : `HTTP_${response.status}`,
    maskText(answer?.message || `Resend answered ${response.status}.`),
    {
      responseCode: response.status,
      retryAfter: Number(response.headers.get("retry-after")) || null,
    }
  );
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One message to one person, so a stored value that names several
 * recipients can't reach any of them.
 *
 * idempotencyKey: Resend sends only one email per key in 24 hours, so a
 * retry after an unclear failure can't become a second email.
 * tags: [{ name, value }], which Resend repeats in its events.
 */
const sendEmail = async ({ to, subject, html, text, replyTo, headers, idempotencyKey, tags }) => {
  if (!isValidEmail(to)) {
    throw mailError("EENVELOPE", "The recipient must be exactly one email address.");
  }
  if (headers) checkHeaders(headers);

  const request = {
    body: {
      ...senderFields(replyTo),
      to,
      // Subjects can hold note titles and names; Resend refuses line breaks
      subject: String(subject ?? "").replace(/\s*[\r\n]+\s*/g, " "),
      html,
      text,
      headers,
      tags,
    },
    headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
  };

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await resendRequest("POST", "/emails", request);
    } catch (error) {
      // Not accepted, and over within seconds (unlike a used-up quota)
      if (error.code !== "rate_limit_exceeded" || attempt >= RATE_LIMIT_TRIES) throw error;
      await wait(
        Math.min(error.retryAfter ? error.retryAfter * 1000 : RATE_LIMIT_WAIT_MS, RATE_LIMIT_MAX_WAIT_MS)
      );
    }
  }
};

/** What went wrong, safe to log: no credentials and no addresses. */
const describeMailError = (error) => ({
  code: error?.code,
  responseCode: error?.responseCode,
  message: maskText(error?.message || error),
});

/** Whether there is an API key; says nothing about it being valid. */
const isConfigured = () => Boolean((process.env.RESEND_API_KEY ?? "").trim());

module.exports = { sendEmail, describeMailError, resendRequest, isConfigured };
