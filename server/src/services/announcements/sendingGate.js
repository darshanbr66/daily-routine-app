const mail = require("../../config/mail");
const { appUrl } = require("./emailLayout");

/**
 * Announcements stay off until someone has verified a sender domain in
 * Resend and approved it here. All of these are needed:
 *
 *   ANNOUNCEMENTS_ENABLED=true
 *   ANNOUNCEMENT_SENDER_DOMAIN  the approved domain, verified in Resend
 *   MAIL_FROM                   an address on exactly that domain
 *   the Resend API key and CLIENT_URL, as for every email
 *
 * A sending-only API key can't ask Resend whether a domain is verified, so
 * the approved domain must only be set once Resend shows it as verified.
 */
// Resend's test sender: it only delivers to the Resend account's owner
const TEST_DOMAIN = /(^|\.)resend\.dev$/;

const setting = (name) => (process.env[name] ?? "").trim();

const refusal = () => {
  if (setting("ANNOUNCEMENTS_ENABLED") !== "true") {
    return "Sending announcements is turned off.";
  }
  const approved = setting("ANNOUNCEMENT_SENDER_DOMAIN").toLowerCase();
  if (!approved || TEST_DOMAIN.test(approved)) {
    return "A verified sender domain has not been approved yet.";
  }
  if (setting("MAIL_FROM").split("@")[1]?.toLowerCase() !== approved) {
    return "The sender address is not on the approved domain.";
  }
  if (!mail.isConfigured()) return "The email provider is not set up.";
  if (!appUrl()) return "The website's address is not set up.";
  return null;
};

const status = () => {
  const reason = refusal();
  return { enabled: reason === null, reason };
};

const assertEnabled = () => {
  const reason = refusal();
  if (reason) {
    throw Object.assign(new Error(`${reason} You can still write and preview announcements.`), {
      status: 409,
    });
  }
};

module.exports = { status, assertEnabled };
