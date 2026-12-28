const crypto = require("crypto");

const reminderRepository = require("../../repositories/savingsReminder.repository");
// Called as mail.sendEmail(...) (the module exports an object)
const mail = require("../../config/mail");
const { isValidEmail } = require("../../utils/email");
const { TIME_ZONE, addDays, indiaNow } = require("./challenge");
const { confirmationEmail } = require("./reminderEmail");
const { parseReminderSettings, parseCode } = require("./validation");

const DEFAULT_TIME = "09:00";

const CODE_MINUTES = 10;
const CODE_COOLDOWN_MS = 60 * 1000;
const CODE_MAX_ATTEMPTS = 5;

const failure = (status, message) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

const settingsView = (preference, recipient) => {
  const pausedUntil = preference?.pausedUntil ?? null;
  return {
    enabled: preference?.enabled ?? false,
    time: preference?.time ?? DEFAULT_TIME,
    timeZone: TIME_ZONE,
    // null: always the current year
    year: preference?.year ?? null,
    // The date reminders start again; null when not paused
    pausedUntil: pausedUntil > indiaNow().date ? pausedUntil : null,
    email: recipient.email,
    emailVerified: Boolean(recipient.isEmailVerified),
  };
};

const getSettings = async (userId) => {
  const [preference, recipient] = await Promise.all([
    reminderRepository.getPreference(userId),
    reminderRepository.getRecipient(userId),
  ]);
  return settingsView(preference, recipient);
};

const updateSettings = async (userId, body) => {
  const { pauseDays, ...changes } = parseReminderSettings(body);
  if (pauseDays !== undefined) {
    changes.pausedUntil =
      pauseDays === 0 ? null : addDays(indiaNow().date, pauseDays);
  }
  await reminderRepository.savePreference(userId, changes);
  return getSettings(userId);
};

const hashCode = (userId, code) =>
  crypto.createHash("sha256").update(`${userId}:${code}`).digest("hex");

/**
 * Emails a code to the account's own address. The app has no other email
 * verification, and reminders only go to verified addresses.
 */
const sendCode = async (userId) => {
  const recipient = await reminderRepository.getRecipient(userId);
  if (recipient.isEmailVerified) return getSettings(userId);
  if (!isValidEmail(recipient.email)) {
    throw failure(400, "This account's email address isn't valid.");
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const now = Date.now();
  const started = await reminderRepository.startConfirmation(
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
  if (!started) {
    throw failure(429, "Please wait a minute before asking for another code.");
  }

  try {
    await mail.sendEmail({
      to: recipient.email,
      ...confirmationEmail({
        firstName: recipient.firstName,
        code,
        minutes: CODE_MINUTES,
      }),
    });
  } catch (error) {
    console.error(
      "[savings] Confirmation email failed:",
      mail.describeMailError(error).code
    );
    // Don't make the user wait for an email that never left
    await reminderRepository.clearConfirmation(userId);
    throw failure(503, "[savings] The confirmation email could not be sent.");
  }
  return getSettings(userId);
};

const confirmCode = async (userId, body) => {
  const code = parseCode(body);
  const confirmation = await reminderRepository.useConfirmationAttempt(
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
  if (
    !matches ||
    !(await reminderRepository.markEmailVerified(userId, confirmation.email))
  ) {
    throw failure(400, "That code is wrong or has expired.");
  }
  await reminderRepository.clearConfirmation(userId);
  return getSettings(userId);
};

module.exports = { getSettings, updateSettings, sendCode, confirmCode };
