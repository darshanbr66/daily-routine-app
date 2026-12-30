const crypto = require("crypto");

const reminderRepository = require("../../repositories/savingsReminder.repository");
// Called as mail.sendEmail(...) (the module exports an object)
const mail = require("../../config/mail");
const { isValidEmail } = require("../../utils/email");
const { TIME_ZONE, addDays, indiaNow } = require("./challenge");
const { confirmationEmail, copyCodeUrl } = require("./reminderEmail");
const { parseReminderSettings, parseCode, parseTicket } = require("./validation");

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

const hashTicket = (ticket) =>
  crypto.createHash("sha256").update(ticket).digest("hex");

/** The code, readable only with the ticket (32 random bytes: the key). */
const sealCode = (code, ticket) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(ticket, "base64url"), iv);
  const sealed = Buffer.concat([cipher.update(code, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
};

const openCode = (sealedCode, ticket) => {
  const data = Buffer.from(sealedCode, "base64url");
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    Buffer.from(ticket, "base64url"),
    data.subarray(0, 12),
    { authTagLength: 16 }
  );
  decipher.setAuthTag(data.subarray(12, 28));
  return decipher.update(data.subarray(28), undefined, "utf8") + decipher.final("utf8");
};

/**
 * The code for the page behind the email's Copy code button. It needs no
 * sign-in, so it works wherever the email is read: the ticket proves the
 * reader has the email, which shows the same code. Confirming still needs
 * the signed-in account, and the code's expiry and tries still apply.
 */
const viewCode = async (body) => {
  const ticket = parseTicket(body);
  const confirmation = await reminderRepository.findByTicket(
    hashTicket(ticket),
    new Date(),
    CODE_MAX_ATTEMPTS
  );
  if (!confirmation) {
    throw failure(404, "This code has expired or was already used.");
  }
  return { code: openCode(confirmation.sealedCode, ticket) };
};

/**
 * Emails a code to the account's own address. The app has no other email
 * verification, and reminders only go to verified addresses. If it is
 * already verified nothing is sent, and the answer has emailVerified true.
 */
const sendCode = async (userId) => {
  const recipient = await reminderRepository.getRecipient(userId);
  if (recipient.isEmailVerified) return getSettings(userId);
  if (!isValidEmail(recipient.email)) {
    throw failure(400, "This account's email address isn't valid.");
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const ticket = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  const started = await reminderRepository.startConfirmation(
    userId,
    {
      email: recipient.email,
      codeHash: hashCode(userId, code),
      ticketHash: hashTicket(ticket),
      sealedCode: sealCode(code, ticket),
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
        copyUrl: copyCodeUrl(ticket),
      }),
    });
  } catch (error) {
    console.error(
      "[savings] Confirmation email failed:",
      mail.describeMailError(error)
    );
    // Don't make the user wait for an email that never left
    await reminderRepository.clearConfirmation(userId);
    const unavailable = failure(
      503,
      "We couldn't send the confirmation email. Your reminder settings are saved. Please try again later."
    );
    unavailable.expose = true;
    throw unavailable;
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

module.exports = {
  getSettings,
  updateSettings,
  sendCode,
  viewCode,
  confirmCode,
};
