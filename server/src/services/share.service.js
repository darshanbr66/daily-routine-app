const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const Share = require("../models/Share");
const ShareOtp = require("../models/ShareOtp");
const Note = require("../models/Note");
const User = require("../models/User");

const { sendEmail } = require("../config/mail");
const { openDownloadStream } = require("../config/gridfs");

const MAX_RECIPIENTS = 20;
const OTP_TTL_MINUTES = 10;
const OTP_RESEND_SECONDS = 60;
const OTP_MAX_PER_HOUR = 5;
const OTP_MAX_ATTEMPTS = 5;
const VIEWER_TOKEN_TTL = "7d";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const httpError = (status, message, extra = {}) => {
  const error = new Error(message);
  error.status = status;
  Object.assign(error, extra);
  return error;
};

// Separate secret so a viewer token can never pass as a login token
const viewerSecret = () =>
  `${process.env.JWT_ACCESS_SECRET}:share-viewer`;

const hashCode = (shareId, email, code) =>
  crypto
    .createHash("sha256")
    .update(`${shareId}:${email}:${code}`)
    .digest("hex");

const escapeHtml = (value = "") =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const clientUrl = () =>
  (process.env.CLIENT_URL || "").replace(/\/+$/, "");

const shareUrl = (token) => `${clientUrl()}/s/${token}`;

const displayName = (user) =>
  user
    ? [user.firstName, user.lastName]
        .filter(Boolean)
        .join(" ") || user.email
    : "Someone";

const isExpired = (share) =>
  Boolean(share.expiresAt) &&
  share.expiresAt.getTime() < Date.now();

const hasRecipient = (share, email) =>
  Boolean(email) &&
  share.recipients.some(
    (r) => r.email === String(email).toLowerCase()
  );

const normalizeRecipients = (list, ownerEmail) => {
  if (!Array.isArray(list)) return [];

  const emails = [
    ...new Set(
      list
        .map((e) => String(e || "").trim().toLowerCase())
        .filter(Boolean)
    ),
  ].filter((e) => e !== String(ownerEmail || "").toLowerCase());

  const invalid = emails.find((e) => !EMAIL_RE.test(e));
  if (invalid) {
    throw httpError(400, `Invalid email: ${invalid}`);
  }

  if (emails.length > MAX_RECIPIENTS) {
    throw httpError(
      400,
      `You can share with at most ${MAX_RECIPIENTS} people.`
    );
  }

  return emails;
};

const parseExpiry = (expiresAt) => {
  if (expiresAt === null || expiresAt === undefined || expiresAt === "") {
    return null;
  }

  const date = new Date(expiresAt);

  if (Number.isNaN(date.getTime())) {
    throw httpError(400, "Invalid expiry date.");
  }

  if (date.getTime() <= Date.now()) {
    throw httpError(400, "Expiry date must be in the future.");
  }

  return date;
};

const toOwnerView = (share) => ({
  _id: share._id,
  token: share.token,
  url: shareUrl(share.token),
  note: share.note,
  access: share.access,
  recipients: share.recipients.map((r) => r.email),
  includeAttachments: share.includeAttachments,
  expiresAt: share.expiresAt,
  isExpired: isExpired(share),
  views: share.views,
  lastViewedAt: share.lastViewedAt,
  createdAt: share.createdAt,
  updatedAt: share.updatedAt,
});

const sendShareNotification = async ({
  to,
  ownerName,
  noteTitle,
  token,
  restricted,
}) => {
  const link = shareUrl(token);

  await sendEmail({
    to,
    subject: `${ownerName} shared "${noteTitle}" with you`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:24px;">
        <h2 style="color:#4f46e5;margin:0 0 12px;">A note was shared with you</h2>
        <p style="color:#334155;line-height:1.5;">
          <strong>${escapeHtml(ownerName)}</strong> shared
          <strong>"${escapeHtml(noteTitle)}"</strong> with you on Daily Routine.
        </p>
        <p style="margin:24px 0;">
          <a href="${link}" style="background:#4f46e5;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block;">
            Open shared note
          </a>
        </p>
        ${
          restricted
            ? `<p style="color:#64748b;font-size:13px;">This link is private to you. If you don't have a Daily Routine account, you'll be asked to verify this email address with a one-time code.</p>`
            : ""
        }
        <p style="color:#94a3b8;font-size:12px;word-break:break-all;">${link}</p>
      </div>
    `,
  });
};

/* ------------------------------------------------------------------ */
/* Owner                                                               */
/* ------------------------------------------------------------------ */

/**
 * Create the share for a note, or update its settings.
 * The link (token) stays the same on update.
 */
const upsertShareService = async (
  ownerId,
  ownerEmail,
  { noteId, access, recipients, includeAttachments, expiresAt } = {}
) => {
  const note = await Note.findOne({ _id: noteId, user: ownerId }).catch(
    () => null
  );

  if (!note) {
    throw httpError(404, "Note not found.");
  }

  const accessMode = access === "restricted" ? "restricted" : "public";
  const emails = normalizeRecipients(recipients, ownerEmail);

  if (accessMode === "restricted" && emails.length === 0) {
    throw httpError(
      400,
      "Add at least one email for a private share."
    );
  }

  const expiry = parseExpiry(expiresAt);

  let share = await Share.findOne({ note: note._id, owner: ownerId });
  const previousEmails = new Set(
    share ? share.recipients.map((r) => r.email) : []
  );

  if (!share) {
    share = new Share({
      token: crypto.randomBytes(24).toString("base64url"),
      owner: ownerId,
      note: note._id,
    });
  }

  share.access = accessMode;
  const existingAddedAt = new Map(
    share.recipients.map((r) => [r.email, r.addedAt])
  );

  share.recipients = emails.map((email) => ({
    email,
    addedAt: existingAddedAt.get(email) || new Date(),
  }));
  share.includeAttachments = includeAttachments !== false;
  share.expiresAt = expiry;

  await share.save();

  // Notify newly added recipients (best effort, don't block the response)
  const newEmails = emails.filter((e) => !previousEmails.has(e));

  if (newEmails.length) {
    User.findById(ownerId)
      .select("firstName lastName email")
      .lean()
      .then((owner) =>
        Promise.allSettled(
          newEmails.map((to) =>
            sendShareNotification({
              to,
              ownerName: displayName(owner),
              noteTitle: note.title,
              token: share.token,
              restricted: accessMode === "restricted",
            })
          )
        )
      )
      .then((results = []) =>
        results
          .filter((r) => r.status === "rejected")
          .forEach((r) =>
            console.error("Share email failed:", r.reason?.message)
          )
      )
      .catch((err) => console.error("Share email failed:", err.message));
  }

  return toOwnerView(share);
};

const getShareForNoteService = async (ownerId, noteId) => {
  const share = await Share.findOne({ note: noteId, owner: ownerId }).catch(
    () => null
  );

  return share ? toOwnerView(share) : null;
};

const getSentSharesService = async (ownerId) => {
  const shares = await Share.find({ owner: ownerId })
    .populate("note", "title category color updatedAt attachments")
    .sort({ updatedAt: -1 });

  return shares
    .filter((s) => s.note)
    .map((s) => ({
      ...toOwnerView(s),
      note: {
        _id: s.note._id,
        title: s.note.title,
        category: s.note.category,
        color: s.note.color,
        updatedAt: s.note.updatedAt,
        attachmentCount: s.note.attachments?.length || 0,
      },
    }));
};

const deleteShareService = async (ownerId, shareId) => {
  const share = await Share.findOneAndDelete({
    _id: shareId,
    owner: ownerId,
  }).catch(() => null);

  if (!share) {
    throw httpError(404, "Share not found.");
  }

  await ShareOtp.deleteMany({ share: share._id });

  return share;
};

/**
 * Remove shares for a deleted note.
 */
const deleteSharesForNote = async (noteId) => {
  const shares = await Share.find({ note: noteId }).select("_id");

  if (!shares.length) return;

  const ids = shares.map((s) => s._id);

  await Promise.all([
    Share.deleteMany({ _id: { $in: ids } }),
    ShareOtp.deleteMany({ share: { $in: ids } }),
  ]);
};

/* ------------------------------------------------------------------ */
/* Recipient (logged-in app user)                                      */
/* ------------------------------------------------------------------ */

const getReceivedSharesService = async (userId, email) => {
  if (!email) return [];

  const shares = await Share.find({
    "recipients.email": String(email).toLowerCase(),
    owner: { $ne: userId },
  })
    .populate("note", "title category color updatedAt attachments")
    .populate("owner", "firstName lastName email")
    .sort({ updatedAt: -1 });

  return shares
    .filter((s) => s.note && !isExpired(s))
    .map((s) => ({
      _id: s._id,
      token: s.token,
      url: shareUrl(s.token),
      access: s.access,
      expiresAt: s.expiresAt,
      sharedAt:
        s.recipients.find(
          (r) => r.email === String(email).toLowerCase()
        )?.addedAt || s.createdAt,
      owner: {
        name: displayName(s.owner),
        email: s.owner?.email,
      },
      note: {
        title: s.note.title,
        category: s.note.category,
        color: s.note.color,
        updatedAt: s.note.updatedAt,
        attachmentCount: s.includeAttachments
          ? s.note.attachments?.length || 0
          : 0,
      },
    }));
};

/* ------------------------------------------------------------------ */
/* Public link                                                         */
/* ------------------------------------------------------------------ */

const loadActiveShare = async (token) => {
  const share =
    typeof token === "string" && token.length <= 64
      ? await Share.findOne({ token })
      : null;

  if (!share) {
    throw httpError(404, "This link is invalid or sharing was stopped.");
  }

  if (isExpired(share)) {
    throw httpError(410, "This link has expired.");
  }

  return share;
};

/**
 * Viewer = { user?: {id, email}, viewerToken?: string }
 */
const canView = (share, viewer = {}) => {
  if (viewer.user && String(share.owner) === String(viewer.user.id)) {
    return { allowed: true, isOwner: true };
  }

  if (share.access === "public") {
    return { allowed: true };
  }

  if (viewer.user && hasRecipient(share, viewer.user.email)) {
    return { allowed: true };
  }

  if (viewer.viewerToken) {
    try {
      const decoded = jwt.verify(viewer.viewerToken, viewerSecret());

      if (
        decoded.typ === "share" &&
        decoded.sid === String(share._id) &&
        hasRecipient(share, decoded.email)
      ) {
        return { allowed: true };
      }
    } catch {
      // invalid/expired viewer token -> fall through
    }
  }

  return { allowed: false };
};

const getPublicShareService = async (token, viewer) => {
  const share = await loadActiveShare(token);

  const { allowed, isOwner } = canView(share, viewer);

  const owner = await User.findById(share.owner)
    .select("firstName lastName")
    .lean();

  if (!allowed) {
    throw httpError(403, "This note is private. Verify your email to view it.", {
      requiresVerification: true,
      ownerName: displayName(owner),
    });
  }

  const note = await Note.findById(share.note).lean();

  if (!note) {
    throw httpError(404, "This note is no longer available.");
  }

  if (!isOwner) {
    await Share.updateOne(
      { _id: share._id },
      { $inc: { views: 1 }, $set: { lastViewedAt: new Date() } }
    );
  }

  return {
    ownerName: displayName(owner),
    isOwner: Boolean(isOwner),
    access: share.access,
    expiresAt: share.expiresAt,
    note: {
      title: note.title,
      content: note.content,
      category: note.category,
      color: note.color,
      updatedAt: note.updatedAt,
      attachments: share.includeAttachments
        ? (note.attachments || []).map((a) => ({
            fileId: a.fileId,
            filename: a.filename,
            mimeType: a.mimeType,
            size: a.size,
          }))
        : [],
    },
  };
};

const requestShareCodeService = async (token, rawEmail) => {
  const email = String(rawEmail || "").trim().toLowerCase();

  if (!EMAIL_RE.test(email)) {
    throw httpError(400, "Enter a valid email address.");
  }

  const share = await loadActiveShare(token);

  if (share.access !== "restricted") {
    throw httpError(400, "This link does not require verification.");
  }

  // Don't reveal whether the email is on the list
  if (!hasRecipient(share, email)) {
    return;
  }

  const latest = await ShareOtp.findOne({ share: share._id, email }).sort({
    createdAt: -1,
  });

  if (
    latest &&
    Date.now() - latest.createdAt.getTime() < OTP_RESEND_SECONDS * 1000
  ) {
    throw httpError(
      429,
      `Please wait ${OTP_RESEND_SECONDS} seconds before requesting another code.`
    );
  }

  const recentCount = await ShareOtp.countDocuments({
    share: share._id,
    email,
    createdAt: { $gt: new Date(Date.now() - 60 * 60 * 1000) },
  });

  if (recentCount >= OTP_MAX_PER_HOUR) {
    throw httpError(429, "Too many codes requested. Try again later.");
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");

  await ShareOtp.create({
    share: share._id,
    email,
    codeHash: hashCode(share._id, email, code),
    expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000),
  });

  const owner = await User.findById(share.owner)
    .select("firstName lastName email")
    .lean();

  await sendEmail({
    to: email,
    subject: `Your code to view a note from ${displayName(owner)}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:24px;">
        <h2 style="color:#4f46e5;margin:0 0 12px;">Your verification code</h2>
        <p style="color:#334155;">Use this code to view the note shared with you by <strong>${escapeHtml(
          displayName(owner)
        )}</strong>:</p>
        <p style="font-size:32px;letter-spacing:8px;font-weight:bold;color:#0f172a;margin:24px 0;">${code}</p>
        <p style="color:#64748b;font-size:13px;">The code expires in ${OTP_TTL_MINUTES} minutes. If you didn't request it, you can ignore this email.</p>
      </div>
    `,
  });
};

const verifyShareCodeService = async (token, rawEmail, rawCode) => {
  const email = String(rawEmail || "").trim().toLowerCase();
  const code = String(rawCode || "").trim();

  const share = await loadActiveShare(token);

  const otp = await ShareOtp.findOne({
    share: share._id,
    email,
    expiresAt: { $gt: new Date() },
  }).sort({ createdAt: -1 });

  const invalid = () => httpError(400, "Invalid or expired code.");

  if (!otp || !hasRecipient(share, email)) {
    throw invalid();
  }

  if (otp.attempts >= OTP_MAX_ATTEMPTS) {
    throw httpError(429, "Too many wrong attempts. Request a new code.");
  }

  const expected = Buffer.from(otp.codeHash, "hex");
  const actual = Buffer.from(hashCode(share._id, email, code), "hex");

  if (!crypto.timingSafeEqual(expected, actual)) {
    otp.attempts += 1;
    await otp.save();
    throw invalid();
  }

  await ShareOtp.deleteMany({ share: share._id, email });

  return jwt.sign(
    { typ: "share", sid: String(share._id), email },
    viewerSecret(),
    { expiresIn: VIEWER_TOKEN_TTL }
  );
};

const getPublicAttachmentService = async (token, viewer, fileId) => {
  const share = await loadActiveShare(token);

  if (!canView(share, viewer).allowed) {
    throw httpError(403, "Not allowed.");
  }

  if (!share.includeAttachments) {
    throw httpError(404, "Attachment not found.");
  }

  const note = await Note.findById(share.note).lean();

  const attachment = note?.attachments?.find(
    (a) => String(a.fileId) === String(fileId)
  );

  if (!attachment) {
    throw httpError(404, "Attachment not found.");
  }

  return {
    attachment,
    stream: openDownloadStream(attachment.fileId),
  };
};

module.exports = {
  upsertShareService,
  getShareForNoteService,
  getSentSharesService,
  deleteShareService,
  deleteSharesForNote,
  getReceivedSharesService,
  getPublicShareService,
  requestShareCodeService,
  verifyShareCodeService,
  getPublicAttachmentService,
};
