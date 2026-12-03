const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const Share = require("../models/Share");
const ShareOtp = require("../models/ShareOtp");
const Note = require("../models/Note");
const User = require("../models/User");

const { sendEmail } = require("../config/mail");
const {
  openDownloadStream,
  uploadBuffer,
  deleteFile,
} = require("../config/gridfs");

const MAX_RECIPIENTS = 20;
const OTP_TTL_MINUTES = 10;
const OTP_RESEND_SECONDS = 60;
const OTP_MAX_PER_HOUR = 5;
const OTP_MAX_ATTEMPTS = 5;
const VIEWER_TOKEN_TTL = "7d";
const MAX_ATTACHMENTS_PER_NOTE = 10;
const MAX_TITLE_LENGTH = 150;
const MAX_CONTENT_LENGTH = 5000;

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

// Anything other than an explicit "edit" is read-only (covers old links)
const permissionOf = (share) =>
  share.permission === "edit" ? "edit" : "view";

const hasRecipient = (share, email) =>
  Boolean(email) &&
  share.recipients.some(
    (r) => r.email === String(email).toLowerCase()
  );

const idOf = (value) => (value?._id ?? value ?? null);

// A signed-in user is a recipient by linked account or by email
const isRecipientUser = (share, user) =>
  Boolean(user) &&
  (share.recipients.some(
    (r) => r.user && String(idOf(r.user)) === String(user.id)
  ) ||
    hasRecipient(share, user.email));

/**
 * recipients: array of
 *   "name@example.com"     -> typed email (not linked to an account)
 *   { userId: "<id>" }     -> registered user picked from search;
 *                             email comes from the database
 * Returns [{ email, user }], de-duplicated, owner excluded.
 */
const resolveRecipients = async (list, ownerId, ownerEmail) => {
  if (!Array.isArray(list)) return [];

  const userIds = [];
  const typed = [];

  for (const item of list) {
    if (item && typeof item === "object" && item.userId) {
      const id = String(item.userId);
      if (!mongoose.isValidObjectId(id)) {
        throw httpError(400, "Invalid user selected.");
      }
      userIds.push(id);
    } else {
      const email = String(
        (typeof item === "object" ? item?.email : item) || ""
      )
        .trim()
        .toLowerCase();
      if (email) typed.push(email);
    }
  }

  const invalid = typed.find((e) => !EMAIL_RE.test(e));
  if (invalid) {
    throw httpError(400, `Invalid email: ${invalid}`);
  }

  const users = userIds.length
    ? await User.find({
        _id: { $in: [...new Set(userIds)] },
        status: { $nin: ["inactive", "blocked"] },
      })
        .select("email")
        .lean()
    : [];

  if (users.length !== new Set(userIds).size) {
    throw httpError(400, "One of the selected users is no longer available.");
  }

  // Linked users first, so a typed duplicate of their email is dropped
  const byEmail = new Map();
  for (const u of users) {
    byEmail.set(u.email, { email: u.email, user: u._id });
  }
  for (const email of typed) {
    if (!byEmail.has(email)) byEmail.set(email, { email, user: null });
  }

  const owner = String(ownerEmail || "").toLowerCase();
  const recipients = [...byEmail.values()].filter(
    (r) => r.email !== owner && String(r.user) !== String(ownerId)
  );

  if (recipients.length > MAX_RECIPIENTS) {
    throw httpError(
      400,
      `You can share with at most ${MAX_RECIPIENTS} people.`
    );
  }

  return recipients;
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
  permission: permissionOf(share),
  recipients: share.recipients.map((r) => r.email),
  recipientDetails: share.recipients.map((r) => ({
    email: r.email,
    userId: r.user ? String(idOf(r.user)) : null,
    name: r.user?.firstName
      ? displayName(r.user)
      : null,
  })),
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
  canEdit,
  inApp,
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
          ${canEdit ? "You can view and edit it." : "You can view it."}
        </p>
        <p style="margin:24px 0;">
          <a href="${link}" style="background:#4f46e5;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block;">
            Open shared note
          </a>
        </p>
        ${
          inApp
            ? `<p style="color:#64748b;font-size:13px;">You can also find it in Daily Routine under <strong>Shared &rarr; Shared with me</strong>.</p>`
            : ""
        }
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
  {
    noteId,
    access,
    permission,
    recipients,
    includeAttachments,
    expiresAt,
  } = {}
) => {
  const note = await Note.findOne({ _id: noteId, user: ownerId }).catch(
    () => null
  );

  if (!note) {
    throw httpError(404, "Note not found.");
  }

  const accessMode = access === "restricted" ? "restricted" : "public";
  const resolved = await resolveRecipients(recipients, ownerId, ownerEmail);
  const emails = resolved.map((r) => r.email);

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
  share.permission = permission === "edit" ? "edit" : "view";
  const existingAddedAt = new Map(
    share.recipients.map((r) => [r.email, r.addedAt])
  );

  share.recipients = resolved.map(({ email, user }) => ({
    email,
    user,
    addedAt: existingAddedAt.get(email) || new Date(),
  }));
  share.includeAttachments = includeAttachments !== false;
  share.expiresAt = expiry;

  await share.save();
  await share.populate("recipients.user", "firstName lastName");

  const linkedEmails = new Set(
    resolved.filter((r) => r.user).map((r) => r.email)
  );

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
              canEdit: share.permission === "edit",
              inApp: linkedEmails.has(to),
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
  const share = await Share.findOne({ note: noteId, owner: ownerId })
    .populate("recipients.user", "firstName lastName")
    .catch(() => null);

  return share ? toOwnerView(share) : null;
};

const getSentSharesService = async (ownerId) => {
  const shares = await Share.find({ owner: ownerId })
    .populate("note", "title category color updatedAt attachments")
    .populate("recipients.user", "firstName lastName")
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

/**
 * Notes shared with a signed-in user: by linked account
 * (picked from search) or by their account email.
 */
const getReceivedSharesService = async (userId, email) => {
  const lowerEmail = String(email || "").toLowerCase();

  const matchers = [];
  if (mongoose.isValidObjectId(userId)) {
    matchers.push({ "recipients.user": userId });
  }
  if (lowerEmail) {
    matchers.push({ "recipients.email": lowerEmail });
  }
  if (!matchers.length) return [];

  const shares = await Share.find({
    $or: matchers,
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
      permission: permissionOf(s),
      expiresAt: s.expiresAt,
      sharedAt:
        s.recipients.find(
          (r) =>
            (r.user && String(r.user) === String(userId)) ||
            r.email === lowerEmail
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

  if (isRecipientUser(share, viewer.user)) {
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

/**
 * What a recipient sees. Never includes the owner's id, email,
 * recipient list or other notes.
 */
const toPublicView = (share, note, owner, isOwner) => {
  const canEdit = permissionOf(share) === "edit";

  return {
    ownerName: displayName(owner),
    isOwner: Boolean(isOwner),
    access: share.access,
    permission: permissionOf(share),
    canEdit,
    // Editors manage attachments only when attachments are shared
    canManageAttachments: canEdit && share.includeAttachments,
    maxAttachments: MAX_ATTACHMENTS_PER_NOTE,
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

const loadOwnerSummary = (ownerId) =>
  User.findById(ownerId).select("firstName lastName").lean();

const getPublicShareService = async (token, viewer) => {
  const share = await loadActiveShare(token);

  const { allowed, isOwner } = canView(share, viewer);

  const owner = await loadOwnerSummary(share.owner);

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

  return toPublicView(share, note, owner, isOwner);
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

/* ------------------------------------------------------------------ */
/* Editor (share link with "edit" permission)                          */
/* ------------------------------------------------------------------ */

/**
 * Every editor operation goes through here: the link must be active,
 * the viewer must be allowed to open it, and the link must grant edit.
 * Checked on each request, so downgrading a link to "view" or
 * stopping sharing takes effect immediately.
 */
const assertCanEdit = async (token, viewer, { attachments = false } = {}) => {
  const share = await loadActiveShare(token);
  const { allowed, isOwner } = canView(share, viewer);

  if (!allowed) {
    throw httpError(403, "Not allowed.");
  }

  if (permissionOf(share) !== "edit") {
    throw httpError(403, "This link is view-only.");
  }

  if (attachments && !share.includeAttachments) {
    throw httpError(403, "Attachments are not shared on this link.");
  }

  return { share, isOwner };
};

const publicViewFor = async (share, note, isOwner) =>
  toPublicView(share, note, await loadOwnerSummary(share.owner), isOwner);

/**
 * Editors may change the title and content only. Category, color, pin,
 * owner and sharing settings are never taken from the request.
 */
const updateSharedNoteService = async (token, viewer, body = {}) => {
  const { share, isOwner } = await assertCanEdit(token, viewer);

  const update = {};

  if (body.title !== undefined) {
    const title = String(body.title ?? "").trim();

    if (!title) {
      throw httpError(400, "Title is required.");
    }
    if (title.length > MAX_TITLE_LENGTH) {
      throw httpError(
        400,
        `Title cannot exceed ${MAX_TITLE_LENGTH} characters.`
      );
    }

    update.title = title;
  }

  if (body.content !== undefined) {
    const content = String(body.content ?? "").trim();

    if (content.length > MAX_CONTENT_LENGTH) {
      throw httpError(
        400,
        `Content cannot exceed ${MAX_CONTENT_LENGTH} characters.`
      );
    }

    update.content = content;
  }

  if (!Object.keys(update).length) {
    throw httpError(400, "Nothing to update.");
  }

  const note = await Note.findOneAndUpdate(
    { _id: share.note, user: share.owner },
    { $set: update },
    { returnDocument: "after", runValidators: true }
  ).lean();

  if (!note) {
    throw httpError(404, "This note is no longer available.");
  }

  return publicViewFor(share, note, isOwner);
};

const addSharedAttachmentService = async (token, viewer, file) => {
  const { share, isOwner } = await assertCanEdit(token, viewer, {
    attachments: true,
  });

  if (!file) {
    throw httpError(400, "No file uploaded.");
  }

  const note = await Note.findOne({ _id: share.note, user: share.owner })
    .select("attachments")
    .lean();

  if (!note) {
    throw httpError(404, "This note is no longer available.");
  }

  if ((note.attachments || []).length >= MAX_ATTACHMENTS_PER_NOTE) {
    throw httpError(
      400,
      `A note can have at most ${MAX_ATTACHMENTS_PER_NOTE} attachments.`
    );
  }

  // Multer decodes filenames as latin1; restore UTF-8 names
  const filename = Buffer.from(file.originalname, "latin1").toString("utf8");

  // Stored as the owner's file so the owner keeps full access to it
  const fileId = await uploadBuffer(file.buffer, filename, {
    user: String(share.owner),
    note: String(share.note),
    mimeType: file.mimetype,
    uploadedViaShare: String(share._id),
  });

  // Re-check the limit atomically in case of parallel uploads
  const updated = await Note.findOneAndUpdate(
    {
      _id: share.note,
      user: share.owner,
      [`attachments.${MAX_ATTACHMENTS_PER_NOTE - 1}`]: { $exists: false },
    },
    {
      $push: {
        attachments: {
          fileId,
          filename,
          mimeType: file.mimetype,
          size: file.size,
        },
      },
    },
    { returnDocument: "after" }
  ).lean();

  if (!updated) {
    await deleteFile(fileId).catch(() => {});
    throw httpError(
      400,
      `A note can have at most ${MAX_ATTACHMENTS_PER_NOTE} attachments.`
    );
  }

  return publicViewFor(share, updated, isOwner);
};

const deleteSharedAttachmentService = async (token, viewer, fileId) => {
  const { share, isOwner } = await assertCanEdit(token, viewer, {
    attachments: true,
  });

  const note = await Note.findOne({ _id: share.note, user: share.owner })
    .select("attachments")
    .lean();

  const attachment = note?.attachments?.find(
    (a) => String(a.fileId) === String(fileId)
  );

  if (!attachment) {
    throw httpError(404, "Attachment not found.");
  }

  const updated = await Note.findOneAndUpdate(
    { _id: share.note, user: share.owner },
    { $pull: { attachments: { fileId: attachment.fileId } } },
    { returnDocument: "after" }
  ).lean();

  if (!updated) {
    throw httpError(404, "This note is no longer available.");
  }

  await deleteFile(attachment.fileId).catch((err) =>
    console.error("Attachment cleanup failed:", err.message)
  );

  return publicViewFor(share, updated, isOwner);
};

module.exports = {
  assertCanEdit,
  updateSharedNoteService,
  addSharedAttachmentService,
  deleteSharedAttachmentService,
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
