const crypto = require("node:crypto");

const announcementRepository = require("../../repositories/announcement.repository");
const preferenceRepository = require("../../repositories/emailPreference.repository");

/**
 * Resend's events about announcement emails (https://resend.com/docs/webhooks).
 * They are signed the Svix way: an HMAC-SHA256 over the id, the time and the
 * raw body. Events can repeat or arrive out of order, so each one only
 * changes a delivery in ways that are right whenever it comes.
 */
const TOLERANCE_SECONDS = 5 * 60;

const failure = (status, message) => Object.assign(new Error(message), { status });

const verify = (rawBody, headers, now = Date.now()) => {
  const secret = (process.env.RESEND_WEBHOOK_SECRET ?? "").trim();
  if (!secret.startsWith("whsec_")) throw failure(503, "Webhooks are not set up.");

  const refuse = () => failure(400, "The signature is not valid.");
  const { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": signatures } = headers;
  if (!id || !/^\d{1,12}$/.test(timestamp ?? "") || !signatures || !Buffer.isBuffer(rawBody)) {
    throw refuse();
  }
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) throw refuse();

  const expected = crypto
    .createHmac("sha256", Buffer.from(secret.slice("whsec_".length), "base64"))
    .update(`${id}.${timestamp}.`)
    .update(rawBody)
    .digest();
  const valid = signatures.split(" ").some((entry) => {
    const [version, signature = ""] = entry.split(",");
    const given = Buffer.from(signature, "base64");
    return version === "v1" && given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
  if (!valid) throw refuse();

  try {
    return JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw failure(400, "The event is not valid JSON.");
  }
};

/** Tags come back as an object; the API takes them as a list. */
const deliveryId = ({ tags } = {}) => {
  const value = Array.isArray(tags)
    ? tags.find(({ name }) => name === "announcement_delivery")?.value
    : tags?.announcement_delivery;
  return /^[a-f0-9]{24}$/.test(value ?? "") ? value : null;
};

const MAYBE_SENT = ["sending", "retry", "unknown"];

const accepted = async (id, data, at) => {
  await announcementRepository.applyEvent(id, MAYBE_SENT, {
    status: "sent",
    sentAt: at,
    nextAttemptAt: null,
    lastError: null,
    providerId: data.email_id ?? null,
  });
};

const returned = async (id, data, permanent, at) => {
  const delivery = await announcementRepository.applyEvent(id, null, {
    status: "bounced",
    nextAttemptAt: null,
    providerId: data.email_id ?? null,
    lastError: permanent
      ? "The address can't receive email."
      : "The recipient's mail server returned the email.",
  });
  if (delivery && permanent) await preferenceRepository.suppress(delivery.user, "bounce", at);
};

const HANDLERS = {
  "email.sent": accepted,
  "email.delivered": async (id, data, at) => {
    await accepted(id, data, at);
    await announcementRepository.applyEvent(id, ["sent"], { deliveredAt: at });
  },
  "email.bounced": (id, data, at) =>
    returned(id, data, /^permanent$/i.test(data.bounce?.type ?? ""), at),
  "email.suppressed": (id, data, at) => returned(id, data, true, at),
  "email.complained": async (id, data, at) => {
    await accepted(id, data, at);
    const delivery = await announcementRepository.applyEvent(id, null, { complainedAt: at });
    if (delivery) await preferenceRepository.suppress(delivery.user, "complaint", at);
  },
  "email.failed": async (id) => {
    await announcementRepository.applyEvent(id, [...MAYBE_SENT, "sent"], {
      status: "failed",
      nextAttemptAt: null,
      lastError: "The email provider could not send the email.",
    });
  },
};

/** Events about the app's other emails have no delivery and are ignored. */
const handle = async (event) => {
  const data = event?.data ?? {};
  const id = deliveryId(data);
  if (!id || !Object.hasOwn(HANDLERS, event.type)) return;
  const at = new Date(event.created_at);
  await HANDLERS[event.type](id, data, Number.isNaN(at.getTime()) ? new Date() : at);
};

module.exports = { verify, handle };
