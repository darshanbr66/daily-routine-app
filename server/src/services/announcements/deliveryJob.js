const announcementRepository = require("../../repositories/announcement.repository");
const preferenceRepository = require("../../repositories/emailPreference.repository");
// Called as mail.sendEmail(...) (the module exports an object)
const mail = require("../../config/mail");
const lock = require("../admin/lock");
const audience = require("./audience");
const { personalize } = require("./announcementEmail");
const { deleteUnused } = require("./images");
const sendingGate = require("./sendingGate");

/**
 * Sends the announcements that are due. Run every 5 minutes by an outside
 * scheduler (scripts/announcements.js). Everything it needs to know is in
 * the database: a missed or stopped run is continued by the next one, only
 * one run works at a time, and nobody gets an announcement twice.
 */
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const LOCK_MS = 10 * MINUTE;
const RUN_MS = 4 * MINUTE;
// Far longer than one email can take: past this the job must have stopped
const CLAIM_MS = 15 * MINUTE;
const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 5 * MINUTE;
// Resend remembers an idempotency key for 24 hours
const SAFE_RETRY_MS = 23 * HOUR;
const REFUSALS_IN_A_ROW = 5;
const UNUSED_IMAGE_MS = 7 * DAY;

const DEFAULT_HOURLY_LIMIT = 20;
const DEFAULT_DAILY_LIMIT = 50;

const limitSetting = (name, fallback) => {
  const value = (process.env[name] ?? "").trim();
  if (!value) return fallback;
  if (!/^\d{1,6}$/.test(value)) throw new Error(`${name} must be a whole number.`);
  return Number(value);
};

const startOfUtcDay = (date) =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

/** How many emails may still be sent now, within both limits. */
const remainingBudget = async (now) => {
  const [lastHour, today] = await Promise.all([
    announcementRepository.countAttemptsSince(new Date(now.getTime() - HOUR)),
    announcementRepository.countAttemptsSince(startOfUtcDay(now)),
  ]);
  return Math.max(
    0,
    Math.min(
      limitSetting("ANNOUNCEMENT_HOURLY_LIMIT", DEFAULT_HOURLY_LIMIT) - lastHour,
      limitSetting("ANNOUNCEMENT_DAILY_LIMIT", DEFAULT_DAILY_LIMIT) - today
    )
  );
};

/**
 * What a failed send means:
 *   retry      certainly not accepted
 *   uncertain  may have been accepted; the same idempotency key makes
 *              another try safe while Resend remembers it
 *   unknown    may have been accepted and can't be tried again safely
 *   failed     this email was refused for good
 *   wait       the day's quota is used up
 *   stop       no announcement can be sent until someone fixes something
 */
const outcomeOf = (error) => {
  const { code, responseCode: status, syscall } = error;
  if (code === "daily_quota_exceeded") return "wait";
  if (
    ["monthly_quota_exceeded", "EMAIL_NOT_CONFIGURED", "invalid_from_address"].includes(code) ||
    [401, 403].includes(status)
  ) {
    return "stop";
  }
  if (code === "concurrent_idempotent_requests") return "uncertain";
  if (status === 409) return "unknown";
  if (status === 429) return "retry";
  if (status >= 500) return "uncertain";
  if (status >= 400 || ["EENVELOPE", "EHEADER"].includes(code)) return "failed";
  return ["connect", "getaddrinfo"].includes(syscall) || code === "UND_ERR_CONNECT_TIMEOUT"
    ? "retry"
    : "unknown";
};

const safeError = (error) => {
  const { code, message } = mail.describeMailError(error);
  return `${code ?? "ERROR"}: ${message}`.slice(0, 400);
};

const pauseReason = (error) =>
  error.code === "monthly_quota_exceeded"
    ? "The email provider's monthly limit is used up."
    : "The email provider refused the sender or the API key. Check the email settings.";

/** Makes sure every eligible person has a delivery record. */
const prepareRecipients = async (announcement, keepLock) => {
  for await (const page of audience.recipients(announcement.audience)) {
    if (!(await keepLock())) return false;
    await announcementRepository.addRecipients(
      announcement._id,
      page.map(({ _id }) => _id)
    );
  }
  return Boolean(
    await announcementRepository.change(
      announcement._id,
      { status: "sending" },
      { recipientsReady: true }
    )
  );
};

/**
 * Sends one email.
 * @returns the delivery's new status, "wait" or "stop", or null when it was
 *          taken or cancelled meanwhile
 */
const deliver = async (delivery, announcement, email, clock) => {
  const now = clock();
  if (delivery.maybeAccepted && now - delivery.firstAttemptAt > SAFE_RETRY_MS) {
    await announcementRepository.changeDelivery(delivery, { status: "unknown", nextAttemptAt: null });
    return "unknown";
  }

  // Again right before sending: they may have unsubscribed or been blocked
  const recipient = await preferenceRepository.eligibleRecipient(delivery.user);
  if (!recipient) {
    await announcementRepository.changeDelivery(delivery, {
      status: "skipped",
      nextAttemptAt: null,
      lastError: "No longer able to receive announcements.",
    });
    return "skipped";
  }

  const claimed = await announcementRepository.changeDelivery(delivery, {
    status: "sending",
    attempts: delivery.attempts + 1,
    firstAttemptAt: delivery.firstAttemptAt ?? now,
    lastAttemptAt: now,
    nextAttemptAt: null,
  });
  if (!claimed) return null;

  try {
    const { id } = await mail.sendEmail({
      to: recipient.email,
      subject: announcement.subject,
      ...personalize(email, recipient.unsubscribeToken),
      idempotencyKey: `announcement/${claimed._id}`,
      tags: [{ name: "announcement_delivery", value: String(claimed._id) }],
    });
    // If this write fails it stays "sending" and becomes "unknown"
    await announcementRepository.changeDelivery(claimed, {
      status: "sent",
      sentAt: clock(),
      providerId: id ?? null,
      lastError: null,
    });
    return "sent";
  } catch (error) {
    const outcome = outcomeOf(error);
    const lastError = safeError(error);
    console.error(`[announcements] Delivery ${claimed._id} ${outcome} (attempt ${claimed.attempts}): ${lastError}`);

    if (outcome === "wait" || outcome === "stop") {
      // Not this email's fault: as if it had not been tried
      await announcementRepository.changeDelivery(claimed, {
        status: delivery.status,
        attempts: delivery.attempts,
        firstAttemptAt: delivery.firstAttemptAt,
        lastAttemptAt: delivery.lastAttemptAt,
        nextAttemptAt: delivery.nextAttemptAt,
      });
      return { outcome, reason: pauseReason(error) };
    }

    const maybeAccepted = delivery.maybeAccepted || outcome === "uncertain";
    const again = ["retry", "uncertain"].includes(outcome) && claimed.attempts < MAX_ATTEMPTS;
    const refused = outcome === "failed" || (outcome === "retry" && !maybeAccepted);
    const status = again ? "retry" : refused ? "failed" : "unknown";
    await announcementRepository.changeDelivery(claimed, {
      status,
      maybeAccepted,
      lastError,
      nextAttemptAt: again
        ? new Date(clock().getTime() + RETRY_BASE_MS * 2 ** (claimed.attempts - 1))
        : null,
    });
    return status;
  }
};

const isSending = async (id) => (await announcementRepository.get(id))?.status === "sending";

const pause = (id, reason) =>
  announcementRepository.change(id, { status: "sending" }, { status: "paused", pauseReason: reason });

/** @returns false when the whole run must end */
const work = async (due, run) => {
  let announcement = due;
  if (announcement.status === "scheduled") {
    announcement = await announcementRepository.change(
      due._id,
      { status: "scheduled" },
      { status: "sending", startedAt: run.clock() }
    );
    if (!announcement) return true; // paused or cancelled meanwhile
  }
  if (!announcement.recipientsReady) {
    const ready = await prepareRecipients(announcement, run.keepLock);
    if (!ready) return run.keepLock();
  }

  const { email } = await announcementRepository.getEmail(announcement._id);
  let refusals = 0;
  for (;;) {
    const delivery = await announcementRepository.nextDelivery(announcement._id, run.clock());
    if (!delivery) break;
    if (run.budget <= 0 || run.clock() >= run.endsAt || !(await run.keepLock())) return false;
    if (!(await isSending(announcement._id))) return true;

    const result = await deliver(delivery, announcement, email, run.clock);
    if (result?.outcome === "wait") {
      const tomorrow = new Date(startOfUtcDay(run.clock()).getTime() + DAY);
      await announcementRepository.change(
        announcement._id,
        { status: "sending" },
        { waitingUntil: tomorrow }
      );
      return false;
    }
    if (result?.outcome === "stop") {
      await pause(announcement._id, result.reason);
      return false;
    }
    if (!result) continue;

    run.result[result] += 1;
    if (result !== "skipped") run.budget -= 1;
    refusals = result === "failed" ? refusals + 1 : 0;
    if (refusals >= REFUSALS_IN_A_ROW) {
      await pause(
        announcement._id,
        `The email provider refused ${REFUSALS_IN_A_ROW} emails in a row. See the errors below.`
      );
      return true;
    }
  }

  if (!(await announcementRepository.hasOpenDeliveries(announcement._id))) {
    await announcementRepository.change(
      announcement._id,
      { status: "sending" },
      { status: "completed", completedAt: run.clock(), waitingUntil: null }
    );
  }
  return true;
};

/** Closes what was added or put back while it was being cancelled. */
const closeCancelled = async (id) => {
  if ((await announcementRepository.get(id))?.status === "cancelled") {
    await announcementRepository.cancelDeliveries(id);
  }
};

/**
 * One run. A dry run only counts: it writes and sends nothing.
 * @returns counts, or { skipped } with the reason nothing was done
 */
const runAnnouncements = async ({ clock = () => new Date(), dryRun = false } = {}) => {
  const { enabled, reason } = sendingGate.status();
  const now = clock();

  if (dryRun) {
    const due = await announcementRepository.getDue(now);
    const eligible = await Promise.all(due.map(({ audience: who }) => audience.count(who)));
    return {
      enabled,
      ...(reason ? { reason } : {}),
      due: due.length,
      eligible: eligible.reduce((sum, count) => sum + count, 0),
      budget: await remainingBudget(now),
    };
  }
  if (!enabled) return { skipped: reason };

  await Promise.all([announcementRepository.ensureIndexes(), preferenceRepository.ensureIndexes()]);
  const held = await lock.acquire("announcements", LOCK_MS);
  if (!held) return { skipped: "Another run is still working." };

  const result = { sent: 0, retry: 0, failed: 0, unknown: 0, skipped: 0 };
  try {
    await announcementRepository.closeStale(new Date(now.getTime() - CLAIM_MS));
    await deleteUnused(new Date(now.getTime() - UNUSED_IMAGE_MS), announcementRepository.isImageUsed);

    const due = await announcementRepository.getDue(now);
    if (due.some(({ waitingUntil }) => waitingUntil > now)) return { ...result, waiting: true };

    const run = {
      clock,
      result,
      budget: await remainingBudget(now),
      endsAt: new Date(now.getTime() + RUN_MS),
      keepLock: () => lock.renew(held),
    };
    for (const announcement of due) {
      const goOn = await work(announcement, run);
      await closeCancelled(announcement._id);
      if (!goOn) break;
    }
    return result;
  } finally {
    await lock.release(held);
  }
};

module.exports = { runAnnouncements, outcomeOf, MAX_ATTEMPTS, CLAIM_MS };
