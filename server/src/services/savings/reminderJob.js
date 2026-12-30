const reminderRepository = require("../../repositories/savingsReminder.repository");
const planRepository = require("../../repositories/savingsPlan.repository");
const savingsRepository = require("../../repositories/savings.repository");
// Called as mail.sendEmail(...) (the module exports an object)
const mail = require("../../config/mail");
const { isActiveAccount } = require("../../utils/accountStatus");
const { isValidEmail } = require("../../utils/email");
const challenge = require("./challenge");
const { appUrl, reminderEmail } = require("./reminderEmail");
const { isFullyFunded } = require("./views");

/**
 * Sends today's savings reminders. Run every 5 minutes by an outside
 * scheduler (scripts/savings-reminders.js); everything it needs to know
 * is in the database, so a missed run is caught up by the next one on the
 * same day, and extra or overlapping runs send nothing twice.
 *
 * Today's day number depends on when the user's challenge started. Only
 * today's entry (in India) counts: days saved ahead or missed
 * earlier don't change whether today is complete.
 */
const BATCH_SIZE = 100;
const PARALLEL_SENDS = 5;
const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 5 * 60 * 1000;
// Far longer than the mailer's timeout and waits: past this the job must have stopped
const CLAIM_MS = 15 * 60 * 1000;

/** Today in the user's challenge: { year, challenge, day }, or null. */
const slotOf = (today, start = null) => {
  const slot = challenge.dayOn(today.date, start);
  return slot && { ...slot, challenge: challenge.challengeId(slot.year, start) };
};

const isDue = (preference, today, slot) =>
  Boolean(preference?.enabled) &&
  preference.time <= today.time &&
  [null, slot?.year].includes(preference.year) &&
  !(preference.pausedUntil > today.date);

const canReceive = (recipient) =>
  isActiveAccount(recipient) &&
  isValidEmail(recipient.email) &&
  recipient.isEmailVerified === true;

/**
 * What a failed send means:
 *   retry    the email was definitely not accepted, and may be later
 *   failed   the provider refused it for good
 *   unknown  the connection broke at a point where it may have been
 *            accepted
 *
 * Every attempt for one reminder has the same idempotency key, so trying
 * again after a Resend error can't send a second email.
 */
const outcomeOf = (error) => {
  // Our settings, not this email: worth another try once they are fixed
  // (401 and 403: the API key, or a sender domain that isn't verified)
  if (error.code === "EMAIL_NOT_CONFIGURED") return "retry";
  if ([401, 403].includes(error.responseCode)) return "retry";

  // Another attempt with this key is still running, or was made with other
  // content: that one may have been accepted
  if (error.code === "concurrent_idempotent_requests") return "retry";
  if (error.responseCode === 409) return "unknown";

  // Over a limit, or a problem at Resend
  if (error.responseCode === 429 || error.responseCode >= 500) return "retry";
  if (error.responseCode >= 400) return "failed";
  if (error.code === "EENVELOPE") return "failed";

  const neverConnected =
    ["connect", "getaddrinfo"].includes(error.syscall) ||
    error.code === "UND_ERR_CONNECT_TIMEOUT";
  return neverConnected ? "retry" : "unknown";
};

const safeError = (error) => {
  const { code, message } = mail.describeMailError(error);
  return `${code ?? "ERROR"}: ${message}`;
};

const failureChanges = (error, attempts, now) => {
  const outcome = outcomeOf(error);
  const lastError = safeError(error);
  if (outcome !== "retry") return { status: outcome, lastError };
  if (attempts >= MAX_ATTEMPTS) return { status: "failed", lastError };
  return {
    status: "retry",
    lastError,
    nextAttemptAt: new Date(now.getTime() + RETRY_BASE_MS * 2 ** (attempts - 1)),
  };
};

/** Users whose reminder is due and whose entry for today is incomplete. */
async function* dueUsers(today, now) {
  let afterId = null;
  for (;;) {
    const batch = await reminderRepository.getDuePreferences(today, {
      afterId,
      limit: BATCH_SIZE,
    });
    if (batch.length === 0) return;
    afterId = batch.at(-1)._id;

    const plans = await planRepository.getPlans(
      batch.map((preference) => preference.user)
    );
    const starts = new Map(
      plans.map((plan) => [String(plan.user), plan.startDate])
    );
    const slots = batch.flatMap((preference) => {
      const slot = slotOf(today, starts.get(String(preference.user)));
      return slot && isDue(preference, today, slot)
        ? [{ user: preference.user, ...slot }]
        : [];
    });
    const users = slots.map(({ user }) => user);
    const [handled, entries] = await Promise.all([
      reminderRepository.getHandledUsers(users, today.date, now),
      savingsRepository.getDayEntries(slots),
    ]);
    const done = new Set([
      ...handled.map(String),
      ...entries.filter(isFullyFunded).map((entry) => String(entry.user)),
    ]);
    yield users.filter((user) => !done.has(String(user)));
  }
}

/** Reads everything again: it may have changed since the batch was read. */
const prepare = async (userId, today) => {
  const start = (await planRepository.getPlan(userId))?.startDate ?? null;
  const slot = slotOf(today, start);
  if (!slot) return null;

  const [preference, recipient, entry, [totals]] = await Promise.all([
    reminderRepository.getPreference(userId),
    reminderRepository.getRecipient(userId),
    savingsRepository.getEntry(userId, slot.challenge, slot.day, null),
    savingsRepository.getTotals(userId, slot.challenge),
  ]);
  if (
    !isDue(preference, today, slot) ||
    !canReceive(recipient) ||
    isFullyFunded(entry)
  ) {
    return null;
  }
  return {
    challenge: slot.challenge,
    day: slot.day,
    scheduledFor: new Date(`${today.date}T${preference.time}:00+05:30`),
    email: {
      to: recipient.email,
      ...reminderEmail({
        firstName: recipient.firstName,
        year: slot.year,
        day: slot.day,
        start,
        alreadyFunded: entry?.extraAmount ?? 0,
        hasProgress: Boolean(totals),
      }),
    },
  };
};

/** @returns "sent", "retry", "failed", "unknown" or "skipped" */
const remind = async (userId, today, clock) => {
  // A long run must not send yesterday's reminder after midnight
  if (challenge.indiaNow(clock()).date !== today.date) return "skipped";

  const prepared = await prepare(userId, today);
  if (!prepared) return "skipped";

  const claimed = await reminderRepository.claimReminder(
    {
      user: userId,
      challenge: prepared.challenge,
      day: prepared.day,
      date: today.date,
      scheduledFor: prepared.scheduledFor,
    },
    clock()
  );
  if (!claimed) return "skipped";

  let changes;
  try {
    await mail.sendEmail({
      ...prepared.email,
      idempotencyKey: `savings-reminder/${claimed._id}`,
    });
    changes = { status: "sent", sentAt: clock(), lastError: null };
  } catch (error) {
    changes = failureChanges(error, claimed.attempts, clock());
    console.error(
      `[savings] Reminder ${claimed._id} ${changes.status} (attempt ${claimed.attempts}): ${changes.lastError}`
    );
  }
  // If this write fails the record stays "sending" and becomes "unknown"
  await reminderRepository.finishReminder(claimed, changes);
  return changes.status;
};

/**
 * One run. A dry run only counts who would be considered: it writes and
 * sends nothing.
 */
const runReminders = async ({ clock = () => new Date(), dryRun = false } = {}) => {
  if (!appUrl()) {
    throw new Error("CLIENT_URL is missing or not a valid web address.");
  }

  const now = clock();
  const today = challenge.indiaNow(now);
  const result = { date: today.date, due: 0, sent: 0, retry: 0, failed: 0, unknown: 0, skipped: 0, errors: 0 };

  if (!dryRun) {
    await reminderRepository.ensureIndexes();
    await reminderRepository.closeStaleReminders({
      today: today.date,
      claimedBefore: new Date(now.getTime() - CLAIM_MS),
    });
  }
  if (today.date < challenge.MIN_START_DATE) return result;

  for await (const users of dueUsers(today, now)) {
    result.due += users.length;
    if (dryRun) continue;

    for (let i = 0; i < users.length; i += PARALLEL_SENDS) {
      await Promise.all(
        users.slice(i, i + PARALLEL_SENDS).map(async (userId) => {
          try {
            result[await remind(userId, today, clock)] += 1;
          } catch (error) {
            // One user's problem must not stop the others
            result.errors += 1;
            console.error(`[savings] Reminder for user ${userId} failed: ${error.message}`);
          }
        })
      );
    }
  }
  return result;
};

module.exports = { runReminders, outcomeOf, MAX_ATTEMPTS, CLAIM_MS };
