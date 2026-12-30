const crypto = require("node:crypto");

const preferenceRepository = require("../repositories/emailPreference.repository");
// Called as mail.sendEmail(...) (the module exports an object)
const mail = require("../config/mail");
const { isValidEmail } = require("../utils/email");
const { confirmationEmail } = require("./emailPreferenceEmail");

/** Change it whenever the wording next to the checkbox in Settings changes. */
const CONSENT_VERSION = "2026-12-30";

const CODE_MINUTES = 10;
const CODE_COOLDOWN_MS = 60 * 1000;
const CODE_MAX_ATTEMPTS = 5;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const failure = (status, message, extra) =>
  Object.assign(new Error(message), { status, ...extra });

const getPreferences = async (userId) => {
  const [preference, recipient] = await Promise.all([
    preferenceRepository.getPreference(userId),
    preferenceRepository.getRecipient(userId),
  ]);
  return {
    productUpdates: preference?.productUpdates ?? false,
    email: recipient.email,
    emailVerified: Boolean(recipient.isEmailVerified),
    // Emails to this address were returned or marked as spam
    suppressed: Boolean(preference?.suppressedAt),
  };
};

const updatePreferences = async (userId, body) => {
  const productUpdates = body?.productUpdates;
  if (typeof productUpdates !== "boolean") {
    throw failure(400, "Choose whether to receive product updates.");
  }
  const current = await preferenceRepository.getPreference(userId);
  if ((current?.productUpdates ?? false) !== productUpdates) {
    if (productUpdates) {
      await preferenceRepository.optIn(userId, {
        consentAt: new Date(),
        consentSource: "settings",
        consentVersion: CONSENT_VERSION,
      });
    } else {
      await preferenceRepository.optOut(userId, new Date());
    }
  }
  return getPreferences(userId);
};

const hashCode = (userId, code) =>
  crypto.createHash("sha256").update(`${userId}:${code}`).digest("hex");

/** Emails a code to the account's own address, unless it is verified. */
const sendCode = async (userId) => {
  const recipient = await preferenceRepository.getRecipient(userId);
  if (recipient.isEmailVerified) return getPreferences(userId);
  if (!isValidEmail(recipient.email)) {
    throw failure(400, "This account's email address isn't valid.");
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const now = Date.now();
  const started = await preferenceRepository.startConfirmation(
    userId,
    {
      email: recipient.email,
      codeHash: hashCode(userId, code),
      sentAt: new Date(now),
      expiresAt: new Date(now + CODE_MINUTES * 60 * 1000),
      attempts: 0,
    },
    new Date(now - CODE_COOLDOWN_MS)
  );
  if (!started) throw failure(429, "Please wait a minute before asking for another code.");

  try {
    await mail.sendEmail({
      to: recipient.email,
      ...confirmationEmail({ firstName: recipient.firstName, code, minutes: CODE_MINUTES }),
    });
  } catch (error) {
    console.error("[email] Confirmation email failed:", mail.describeMailError(error));
    // Don't make the user wait for an email that never left
    await preferenceRepository.clearConfirmation(userId);
    throw failure(503, "We couldn't send the confirmation email. Please try again later.", {
      expose: true,
    });
  }
  return getPreferences(userId);
};

const confirmCode = async (userId, body) => {
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!/^\d{6}$/.test(code)) throw failure(400, "Enter the 6-digit code.");

  const confirmation = await preferenceRepository.useConfirmationAttempt(
    userId,
    new Date(),
    CODE_MAX_ATTEMPTS
  );
  const matches =
    confirmation &&
    crypto.timingSafeEqual(
      Buffer.from(confirmation.codeHash, "hex"),
      Buffer.from(hashCode(userId, code), "hex")
    );
  if (!matches || !(await preferenceRepository.markEmailVerified(userId, confirmation.email))) {
    throw failure(400, "That code is wrong or has expired.");
  }
  await preferenceRepository.clearConfirmation(userId);
  return getPreferences(userId);
};

/** The same answer for every link, so it reveals nothing. */
const unsubscribe = async (token) => {
  if (TOKEN_RE.test(token)) {
    await preferenceRepository.unsubscribeByToken(token, new Date());
  }
};

module.exports = {
  getPreferences,
  updatePreferences,
  sendCode,
  confirmCode,
  unsubscribe,
  CONSENT_VERSION,
};
