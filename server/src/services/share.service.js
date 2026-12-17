const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const Share = require("../models/Share");
const ShareOtp = require("../models/ShareOtp");
const NoteShareLink = require("../models/NoteShareLink");
const Note = require("../models/Note");
const User = require("../models/User");

const { sendEmail } = require("../config/mail");
const { openDownloadStream } = require("../config/gridfs");

const {
  loadActor,
  sharedLinkActor,
  runAtomic,
  recordActivity,
  listActivity,
  listVersions,
  getVersion,
  revisionOf,
  applyNoteChanges,
  restoreVersion,
  maskEmail,
} = require("./noteHistory.service");

const {
  MAX_ATTACHMENTS_PER_NOTE,
  addAttachment,
  removeAttachment,
  replaceAttachment,
  attachmentMeta,
} = require("./attachment.helpers");

const MAX_RECIPIENTS = 20;
const OTP_TTL_MINUTES = 10;
const OTP_RESEND_SECONDS = 60;
const OTP_MAX_PER_HOUR = 5;
const OTP_MAX_ATTEMPTS = 5;
const VIEWER_TOKEN_TTL = "7d";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Public links ("Anyone with the link"): 32 random bytes from the OS
 * CSPRNG (256 bits), base64url, 43 characters. Only sha256(token) is
 * stored. Older share links (Share.token, 32 characters) never have
 * this length, so the two kinds can't be confused.
 */
const LINK_TOKEN_BYTES = 32;
const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_LINK_HISTORY = 10;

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

/* ------------------------- Public link tokens ------------------------ */

const newLinkToken = () =>
  crypto.randomBytes(LINK_TOKEN_BYTES).toString("base64url");

const hashLinkToken = (token) =>
  crypto.createHash("sha256").update(String(token)).digest("hex");

/**
 * A public link seen through the same shape as a Share, so viewing,
 * editing, attachments and history go through one set of checks.
 * Links have no recipients; their permission applies to everyone who
 * has the URL.
 */
const asLinkShare = (link) => ({
  kind: "link",
  _id: link._id,
  link,
  owner: link.owner,
  note: link.note,
  access: "public",
  permission: link.permission === "edit" ? "edit" : "view",
  includeAttachments: link.includeAttachments !== false,
  expiresAt: link.expiresAt,
  recipients: [],
});

const isLinkShare = (share) => share?.kind === "link";

const linkStatus = (link) => {
  if (link.status !== "active") return "revoked";
  return isExpired(link) ? "expired" : "active";
};

/**
 * Effective permission of a link. Editing is only ever granted to
 * people the owner added ("restricted" links). Older "anyone with the
 * link can edit" links are treated as view-only until the owner
 * reconfigures them; anything other than an explicit "edit" is
 * read-only (covers links created before permissions existed).
 */
const permissionOf = (share) => {
  // Public links carry their own permission (Viewer or Editor)
  if (isLinkShare(share)) return share.permission;

  return share.permission === "edit" && share.access === "restricted"
    ? "edit"
    : "view";
};

// Saved as public + edit before that combination was refused
const isLegacyPublicEdit = (share) =>
  !isLinkShare(share) &&
  share.permission === "edit" &&
  share.access !== "restricted";

const hasRecipient = (share, email) =>
  Boolean(email) &&
  share.recipients.some(
    (r) => r.email === String(email).toLowerCase()
  );

const idOf = (value) => (value?._id ?? value ?? null);

/**
 * Editors: added by the owner as a registered account (by account id,
 * never by email alone, since an email typed by the owner is not proof
 * that whoever registered it is that person) on an edit link.
 * actor: loaded from the database by loadActor (active accounts only).
 */
const isEditor = (share, actor) =>
  Boolean(actor) &&
  permissionOf(share) === "edit" &&
  share.recipients.some(
    (r) => r.user && String(idOf(r.user)) === String(actor.id)
  );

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
  // Editing was switched off for this old public link; owner must
  // choose "Only people I add" to let anyone edit again
  legacyPublicEdit: isLegacyPublicEdit(share),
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
 * Recipient snapshot for the activity log (email is shown to the owner
 * only; see noteHistory.recipientLabel).
 */
const recipientValue = (r) => ({
  email: r.email,
  name:
    r.user && typeof r.user === "object" && r.user.firstName
      ? displayName(r.user)
      : null,
  linked: Boolean(r.user),
});

const sameTime = (a, b) =>
  (a ? new Date(a).getTime() : null) === (b ? new Date(b).getTime() : null);

/**
 * Activity entries describing what a share save changed.
 */
const shareChangeEntries = ({ before, share, created, previous, actor }) => {
  const base = { note: share.note, share: share._id, actor };

  if (created) {
    return [
      {
        ...base,
        action: "share_created",
        field: "share",
        to: { access: share.access, permission: permissionOf(share) },
      },
      ...share.recipients.map((r) => ({
        ...base,
        action: "recipient_added",
        field: "recipients",
        to: recipientValue(r),
      })),
    ];
  }

  const entries = [];

  if (before.access !== share.access) {
    entries.push({
      ...base,
      action: "share_access_changed",
      field: "access",
      from: before.access,
      to: share.access,
    });
  }
  if (before.permission !== permissionOf(share)) {
    entries.push({
      ...base,
      action: "share_permission_changed",
      field: "permission",
      from: before.permission,
      to: permissionOf(share),
    });
  }
  if (before.includeAttachments !== share.includeAttachments) {
    entries.push({
      ...base,
      action: "share_attachments_changed",
      field: "includeAttachments",
      from: before.includeAttachments,
      to: share.includeAttachments,
    });
  }
  if (!sameTime(before.expiresAt, share.expiresAt)) {
    entries.push({
      ...base,
      action: "share_expiry_changed",
      field: "expiresAt",
      from: before.expiresAt || null,
      to: share.expiresAt || null,
    });
  }

  const now = new Set(share.recipients.map((r) => r.email));

  for (const r of share.recipients) {
    if (!previous.has(r.email)) {
      entries.push({
        ...base,
        action: "recipient_added",
        field: "recipients",
        to: recipientValue(r),
      });
    }
  }
  for (const [email, value] of previous) {
    if (!now.has(email)) {
      entries.push({
        ...base,
        action: "recipient_removed",
        field: "recipients",
        from: value,
      });
    }
  }

  return entries;
};

/**
 * Create the share for a note, or update its settings.
 * The link (token) stays the same on update.
 *
 * Policy:
 *   anyone with the link  + viewer  -> allowed
 *   only people I add     + viewer  -> allowed
 *   only people I add     + editor  -> allowed; only recipients picked
 *                                      as registered accounts can edit,
 *                                      people added by email can view
 *   anyone with the link  + editor  -> refused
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

  const actor = await loadActor(ownerId);

  if (!actor) {
    throw httpError(401, "Your account is not active.");
  }

  const accessMode = access === "restricted" ? "restricted" : "public";
  const wantedPermission = permission === "edit" ? "edit" : "view";
  const resolved = await resolveRecipients(recipients, ownerId, ownerEmail);
  const emails = resolved.map((r) => r.email);

  if (accessMode === "restricted" && emails.length === 0) {
    throw httpError(
      400,
      "Add at least one email for a private share."
    );
  }

  if (wantedPermission === "edit") {
    if (accessMode !== "restricted") {
      throw httpError(
        400,
        "Anyone with the link can only view. To let people edit, choose \"Only people I add\"."
      );
    }

    if (!resolved.some((r) => r.user)) {
      throw httpError(
        400,
        "Editors need a Daily Routine account. Pick at least one person from the search results."
      );
    }
  }

  const expiry = parseExpiry(expiresAt);

  let share = await Share.findOne({ note: note._id, owner: ownerId }).populate(
    "recipients.user",
    "firstName lastName"
  );
  const created = !share;

  const before = share
    ? {
        access: share.access,
        permission: permissionOf(share),
        includeAttachments: share.includeAttachments,
        expiresAt: share.expiresAt,
      }
    : null;

  const previous = new Map(
    share ? share.recipients.map((r) => [r.email, recipientValue(r)]) : []
  );

  if (!share) {
    share = new Share({
      token: crypto.randomBytes(24).toString("base64url"),
      owner: ownerId,
      note: note._id,
    });
  }

  share.access = accessMode;
  share.permission = wantedPermission;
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

  // Settings and their activity records are saved together
  await runAtomic(async (session) => {
    await share.save({ session });
    await share.populate("recipients.user", "firstName lastName");

    await recordActivity(
      shareChangeEntries({ before, share, created, previous, actor }),
      { session }
    );
  });

  const linkedEmails = new Set(
    resolved.filter((r) => r.user).map((r) => r.email)
  );

  // Notify newly added recipients (best effort, don't block the response)
  const newEmails = emails.filter((e) => !previous.has(e));

  if (newEmails.length) {
    Promise.allSettled(
      newEmails.map((to) =>
        sendShareNotification({
          to,
          ownerName: actor.name,
          noteTitle: note.title,
          token: share.token,
          restricted: accessMode === "restricted",
          // People added by email (no linked account) can only view
          canEdit:
            permissionOf(share) === "edit" && linkedEmails.has(to),
          inApp: linkedEmails.has(to),
        })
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

/**
 * Stop sharing: the link and every recipient's access end immediately.
 */
const deleteShareService = async (ownerId, shareId) => {
  if (!mongoose.isValidObjectId(String(shareId))) {
    throw httpError(404, "Share not found.");
  }

  const actor = await loadActor(ownerId);

  const share = await runAtomic(async (session) => {
    const deleted = await Share.findOneAndDelete(
      { _id: shareId, owner: ownerId },
      { session }
    );

    if (!deleted) return null;

    await ShareOtp.deleteMany({ share: deleted._id }, { session });

    if (actor) {
      await recordActivity(
        {
          note: deleted.note,
          share: deleted._id,
          actor,
          action: "share_revoked",
          field: "share",
          from: {
            access: deleted.access,
            recipients: deleted.recipients.length,
          },
        },
        { session }
      );
    }

    return deleted;
  });

  if (!share) {
    throw httpError(404, "Share not found.");
  }

  return share;
};

/**
 * Remove shares (and their email codes) for a deleted note.
 */
const deleteSharesForNote = async (noteId, session = null) => {
  // Public links go with the note (their tokens stop working)
  await NoteShareLink.deleteMany({ note: noteId }, { session });

  const shares = await Share.find({ note: noteId })
    .select("_id")
    .session(session);

  if (!shares.length) return;

  const ids = shares.map((s) => s._id);

  await Share.deleteMany({ _id: { $in: ids } }, { session });
  await ShareOtp.deleteMany({ share: { $in: ids } }, { session });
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
      // Edit only for people added by account id (see isEditor)
      permission: isEditor(s, { id: String(userId) }) ? "edit" : "view",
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

/**
 * Resolve a link token, checked on every request so revocation, expiry
 * and permission changes apply immediately:
 *  - public link: looked up by the hash of the token; revoked or expired
 *    links are refused
 *  - otherwise an older share link (Share.token), as before
 */
const loadActiveShare = async (token) => {
  if (typeof token !== "string" || token.length > 64) {
    throw httpError(404, "This link is invalid or sharing was stopped.");
  }

  if (LINK_TOKEN_RE.test(token)) {
    const link = await NoteShareLink.findOne({
      tokenHash: hashLinkToken(token),
    });

    if (link) {
      if (link.status !== "active") {
        throw httpError(410, "The owner turned this link off.");
      }
      if (isExpired(link)) {
        throw httpError(410, "This link has expired.");
      }
      return asLinkShare(link);
    }
  }

  const share = await Share.findOne({ token });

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
        return { allowed: true, verifiedEmail: decoded.email };
      }
    } catch {
      // invalid/expired viewer token -> fall through
    }
  }

  return { allowed: false };
};

const ROLE_LABEL = { owner: "owner", editor: "editor", viewer: "viewer" };

const roleOf = (share, actor, isOwner) => {
  if (isOwner) return ROLE_LABEL.owner;
  // Anyone with a public Editor link edits, signed in or not
  if (isLinkShare(share)) {
    return share.permission === "edit" ? ROLE_LABEL.editor : ROLE_LABEL.viewer;
  }
  if (isEditor(share, actor)) return ROLE_LABEL.editor;
  return ROLE_LABEL.viewer;
};

const populatedUser = (value) =>
  value && typeof value === "object" && "firstName" in value ? value : null;

/**
 * People on the note: names, avatars and roles only.
 *  - anonymous visitors see the owner and a count of other people
 *  - recipients see names of registered people; guests (added by
 *    email) are counted, or shown masked to editors
 *  - the owner sees guests' emails (they typed them)
 */
const collaboratorsFor = (share, owner, { role, actor, identified }) => {
  const people = [
    {
      name: displayName(owner),
      avatar: owner?.avatar || "",
      role: "owner",
      isYou: role === "owner",
    },
  ];
  let others = 0;

  for (const r of share.recipients) {
    const user = populatedUser(r.user);
    const active = user && !["inactive", "blocked"].includes(user.status);

    if (!identified) {
      others += 1;
    } else if (active) {
      people.push({
        name: displayName(user),
        avatar: user.avatar || "",
        role: permissionOf(share) === "edit" ? "editor" : "viewer",
        isYou: Boolean(actor) && String(user._id) === actor.id,
      });
    } else if (role === "owner") {
      people.push({ name: r.email, avatar: "", role: "viewer", guest: true });
    } else if (role === "editor") {
      people.push({
        name: maskEmail(r.email),
        avatar: "",
        role: "viewer",
        guest: true,
      });
    } else {
      others += 1;
    }
  }

  return { collaborators: people, otherCollaborators: others };
};

/**
 * Why a viewer of an edit link can't edit, so the page can say so.
 */
const editHintFor = (share, role, actor) => {
  if (isLinkShare(share)) return null;
  if (role !== "viewer" || permissionOf(share) !== "edit") return null;
  if (!actor) return "sign_in";
  if (hasRecipient(share, actor.email)) return "not_linked";
  return null;
};

/**
 * What a recipient sees. Never includes the owner's id, email,
 * recipient emails (except for the owner) or other notes.
 */
const toPublicView = (share, note, owner, ctx) => {
  const { role, actor, identified } = ctx;
  const isOwner = role === "owner";
  const canEdit = role === "owner" || role === "editor";
  const viaLink = isLinkShare(share);

  return {
    ownerName: displayName(owner),
    owner: { name: displayName(owner), avatar: owner?.avatar || "" },
    isOwner,
    role,
    // "link": a public link (Viewer/Editor for anyone with it);
    // "share": the note's people-sharing link
    accessType: viaLink ? "link" : "share",
    // Edits through this page are recorded as "Shared-link editor"
    anonymousEditor: viaLink && role === "editor",
    access: share.access,
    permission: permissionOf(share),
    canEdit,
    // Editors manage attachments only when attachments are shared
    canManageAttachments: canEdit && share.includeAttachments,
    // History holds names of the people on the note and past text: kept
    // to the owner and people added as editors, not anonymous visitors
    canViewActivity: canEdit && (!viaLink || isOwner),
    canRestoreVersions: isOwner,
    editHint: editHintFor(share, role, actor),
    legacyPublicEdit: isOwner && isLegacyPublicEdit(share),
    maxAttachments: MAX_ATTACHMENTS_PER_NOTE,
    expiresAt: share.expiresAt,
    ...collaboratorsFor(share, owner, { role, actor, identified }),
    note: {
      title: note.title,
      content: note.content,
      category: note.category,
      color: note.color,
      updatedAt: note.updatedAt,
      revision: revisionOf(note),
      lastEditedBy: canEdit ? note.lastEditedBy?.name || null : null,
      contentUpdatedAt: note.contentUpdatedAt || null,
      attachments: share.includeAttachments
        ? (note.attachments || []).map((a) => ({
            fileId: a.fileId,
            filename: a.filename,
            mimeType: a.mimeType,
            size: a.size,
            uploadedAt: a.uploadedAt,
          }))
        : [],
    },
  };
};

const loadOwnerSummary = (ownerId) =>
  User.findById(ownerId).select("firstName lastName avatar").lean();

const buildPublicView = async (share, note, ctx) => {
  if (!isLinkShare(share)) {
    await share.populate("recipients.user", "firstName lastName avatar status");
  }
  const owner = await loadOwnerSummary(share.owner);
  return toPublicView(share, note, owner, ctx);
};

const getPublicShareService = async (token, viewer) => {
  const share = await loadActiveShare(token);

  const { allowed, isOwner, verifiedEmail } = canView(share, viewer);

  if (!allowed) {
    const owner = await loadOwnerSummary(share.owner);
    throw httpError(403, "This note is private. Verify your email to view it.", {
      requiresVerification: true,
      ownerName: displayName(owner),
    });
  }

  const note = await Note.findOne({ _id: share.note, user: share.owner }).lean();

  if (!note) {
    throw httpError(404, "This note is no longer available.");
  }

  const actor = viewer.user ? await loadActor(viewer.user.id) : null;
  const role = roleOf(share, actor, isOwner);

  if (!isOwner) {
    if (isLinkShare(share)) {
      await NoteShareLink.updateOne(
        { _id: share._id, status: "active" },
        { $inc: { opens: 1 }, $set: { lastOpenedAt: new Date() } }
      );
    } else {
      await Share.updateOne(
        { _id: share._id },
        { $inc: { views: 1 }, $set: { lastViewedAt: new Date() } }
      );
    }
  }

  return buildPublicView(share, note, {
    role,
    actor,
    identified: Boolean(actor || verifiedEmail),
  });
};

/**
 * Send a one-time code to a recipient of a restricted link.
 *
 * The answer is always the same ("if this email has access, a code was
 * sent"), whether or not the email is on the list and whether or not the
 * per-email limit applies, so the endpoint can't be used to find out who
 * a note is shared with. The email is sent in the background so response
 * time doesn't reveal it either. Per-IP limits are applied by the route.
 */
const requestShareCodeService = async (token, rawEmail) => {
  const email = String(rawEmail || "").trim().toLowerCase();

  if (!EMAIL_RE.test(email)) {
    throw httpError(400, "Enter a valid email address.");
  }

  const share = await loadActiveShare(token);

  if (isLinkShare(share) || share.access !== "restricted") {
    throw httpError(400, "This link does not require verification.");
  }

  if (!hasRecipient(share, email)) {
    return;
  }

  // Per-email limits: a resend wait and an hourly cap. Over the limit,
  // no new code is sent (the response stays the same).
  const latest = await ShareOtp.findOne({ share: share._id, email }).sort({
    createdAt: -1,
  });

  if (
    latest &&
    Date.now() - latest.createdAt.getTime() < OTP_RESEND_SECONDS * 1000
  ) {
    return;
  }

  const recentCount = await ShareOtp.countDocuments({
    share: share._id,
    email,
    createdAt: { $gt: new Date(Date.now() - 60 * 60 * 1000) },
  });

  if (recentCount >= OTP_MAX_PER_HOUR) {
    return;
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");

  await ShareOtp.create({
    share: share._id,
    email,
    codeHash: hashCode(share._id, email, code),
    expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000),
  });

  User.findById(share.owner)
    .select("firstName lastName email")
    .lean()
    .then((owner) =>
      sendEmail({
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
      })
    )
    .catch((err) => console.error("Share code email failed:", err.message));
};

const verifyShareCodeService = async (token, rawEmail, rawCode) => {
  const email = String(rawEmail || "").trim().toLowerCase();
  const code = String(rawCode || "").trim();

  const share = await loadActiveShare(token);

  if (isLinkShare(share)) {
    throw httpError(400, "Invalid or expired code.");
  }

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

  const note = await Note.findOne({ _id: share.note, user: share.owner }).lean();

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
/* Collaborators (owner and editors)                                   */
/* ------------------------------------------------------------------ */

/**
 * Every change and every history request goes through here, on each
 * request (so stopping sharing, expiry, removing a recipient or turning
 * editing off takes effect immediately):
 *  - the link exists, isn't expired or revoked
 *  - the caller is signed in; their account is loaded from the database
 *    by the id in the verified login token and must be active
 *  - the caller is the owner, or an editor added by account id on an
 *    edit link (anonymous visitors and email-code viewers never edit)
 *  - attachment operations also need attachments shared on the link
 */
/**
 * Public links: the owner (signed in) keeps full rights. Anyone else
 * needs an Editor link, and acts as the anonymous "Shared-link editor",
 * whether or not they are signed in: the link, not an account, is what
 * granted access, so history never names a person for it. They can
 * change title, content and (when shared) attachments, never sharing
 * settings, ownership, history or versions.
 */
const assertLinkCanEdit = async (
  share,
  viewer,
  { attachments, ownerOnly, history }
) => {
  // A login token was sent but is no longer valid: let the app refresh
  // it rather than record a signed-in owner as an anonymous editor
  if (viewer.invalidAuth) {
    throw httpError(401, "Your session has expired. Sign in again.");
  }

  const owner = viewer.user ? await loadActor(viewer.user.id) : null;
  const isOwner = Boolean(owner) && String(share.owner) === owner.id;

  if (!isOwner) {
    if (ownerOnly) {
      throw httpError(403, "Only the owner can do this.");
    }
    if (history) {
      throw httpError(
        403,
        "History is available to the owner and people added as editors."
      );
    }
    if (share.permission !== "edit") {
      throw httpError(403, "This link is view-only.");
    }
  }

  if (attachments && !share.includeAttachments) {
    throw httpError(403, "Attachments are not shared on this link.");
  }

  return {
    share,
    link: share.link,
    // Anonymous edits carry the request's device details and IP into
    // the audit record (see recordActivity)
    actor: isOwner ? owner : sharedLinkActor(viewer.request || null),
    isOwner,
    role: isOwner ? "owner" : "editor",
  };
};

const assertCanEdit = async (
  token,
  viewer = {},
  { attachments = false, ownerOnly = false, history = false } = {}
) => {
  const share = await loadActiveShare(token);

  if (isLinkShare(share)) {
    return assertLinkCanEdit(share, viewer, { attachments, ownerOnly, history });
  }

  if (!viewer.user) {
    throw httpError(401, "Sign in to edit this note.");
  }

  const actor = await loadActor(viewer.user.id);

  if (!actor) {
    throw httpError(401, "Sign in to edit this note.");
  }

  const isOwner = String(share.owner) === actor.id;

  if (!isOwner) {
    if (ownerOnly) {
      throw httpError(403, "Only the owner can do this.");
    }

    if (!canView(share, viewer).allowed) {
      throw httpError(403, "Not allowed.");
    }

    if (!isEditor(share, actor)) {
      throw httpError(
        403,
        permissionOf(share) === "edit"
          ? "Only people the owner added as editors can change this note."
          : "This link is view-only."
      );
    }
  }

  if (attachments && !share.includeAttachments) {
    throw httpError(403, "Attachments are not shared on this link.");
  }

  return {
    share,
    link: null,
    actor,
    isOwner,
    role: isOwner ? "owner" : "editor",
  };
};

/**
 * Where a change came from, for its activity record: the people-sharing
 * link (share) or a public link (link), never both.
 */
const via = (ctx) =>
  ctx.link
    ? { share: null, link: ctx.link._id }
    : { share: ctx.share._id, link: null };

// Note revision at the time of an attachment change (anonymous editors)
const revisionMeta = (ctx, note) =>
  ctx.link ? { revision: revisionOf(note) } : {};

const editorView = (share, note, { actor, role }) =>
  buildPublicView(share, note, { role, actor, identified: true });

const loadSharedNote = async (share) => {
  const note = await Note.findOne({ _id: share.note, user: share.owner }).lean();
  if (!note) throw httpError(404, "This note is no longer available.");
  return note;
};

/**
 * Title and content only. Category, colour, pin, owner and sharing
 * settings are never taken from the request.
 * body.baseRevision: the revision the edit started from (409 if stale).
 */
const updateSharedNoteService = async (token, viewer, body = {}) => {
  const ctx = await assertCanEdit(token, viewer);

  if (body.title === undefined && body.content === undefined) {
    throw httpError(400, "Nothing to update.");
  }

  const { note } = await applyNoteChanges({
    noteId: ctx.share.note,
    ownerId: ctx.share.owner,
    actor: ctx.actor,
    ...via(ctx),
    data: body,
    baseRevision: body.baseRevision,
    allowed: ["title", "content"],
  });

  return editorView(ctx.share, note, ctx);
};

// GridFS metadata: which link the file came through and who uploaded it
const uploadMetadata = (ctx) => ({
  ...(ctx.link
    ? { uploadedViaLink: String(ctx.link._id) }
    : { uploadedViaShare: String(ctx.share._id) }),
  uploadedBy: ctx.actor.id || "shared_link",
});

const addSharedAttachmentService = async (token, viewer, file) => {
  const ctx = await assertCanEdit(token, viewer, { attachments: true });
  const { share, actor } = ctx;

  const { note } = await addAttachment({
    noteId: share.note,
    ownerId: share.owner,
    file,
    metadata: uploadMetadata(ctx),
    activity: (updated, { attachment }) => ({
      note: updated._id,
      ...via(ctx),
      actor,
      action: "attachment_uploaded",
      field: "attachments",
      to: attachment.filename,
      meta: { ...attachmentMeta(attachment), ...revisionMeta(ctx, updated) },
    }),
  });

  return editorView(share, note, ctx);
};

const replaceSharedAttachmentService = async (token, viewer, fileId, file) => {
  const ctx = await assertCanEdit(token, viewer, { attachments: true });
  const { share, actor } = ctx;

  const { note } = await replaceAttachment({
    noteId: share.note,
    ownerId: share.owner,
    fileId,
    file,
    metadata: uploadMetadata(ctx),
    activity: (updated, { previous, attachment }) => ({
      note: updated._id,
      ...via(ctx),
      actor,
      action: "attachment_replaced",
      field: "attachments",
      from: previous.filename,
      to: attachment.filename,
      meta: { ...attachmentMeta(attachment), ...revisionMeta(ctx, updated) },
    }),
  });

  return editorView(share, note, ctx);
};

const deleteSharedAttachmentService = async (token, viewer, fileId) => {
  const ctx = await assertCanEdit(token, viewer, { attachments: true });
  const { share, actor } = ctx;

  const { note } = await removeAttachment({
    noteId: share.note,
    ownerId: share.owner,
    fileId,
    activity: (updated, { attachment }) => ({
      note: updated._id,
      ...via(ctx),
      actor,
      action: "attachment_deleted",
      field: "attachments",
      from: attachment.filename,
      meta: { ...attachmentMeta(attachment), ...revisionMeta(ctx, updated) },
    }),
  });

  return editorView(share, note, ctx);
};

/* ----------------------------- History ------------------------------ */

const getShareActivityService = async (token, viewer, { cursor, limit } = {}) => {
  const { share, actor, isOwner } = await assertCanEdit(token, viewer, {
    history: true,
  });

  return listActivity(share.note, {
    cursor,
    limit,
    viewerId: actor.id,
    isOwner,
    includeAttachments: isOwner || share.includeAttachments,
  });
};

const getShareVersionsService = async (token, viewer) => {
  const { share } = await assertCanEdit(token, viewer, { history: true });
  return listVersions(await loadSharedNote(share));
};

const getShareVersionService = async (token, viewer, revision) => {
  const { share } = await assertCanEdit(token, viewer, { history: true });
  return getVersion(await loadSharedNote(share), revision);
};

/** Owner only. The current text is kept as a version first. */
const restoreShareVersionService = async (token, viewer, revision, body = {}) => {
  const ctx = await assertCanEdit(token, viewer, { ownerOnly: true });
  const note = await loadSharedNote(ctx.share);

  const result = await restoreVersion({
    note,
    revision,
    actor: ctx.actor,
    ...via(ctx),
    baseRevision: body.baseRevision,
  });

  return editorView(ctx.share, result.note, ctx);
};

/* ------------------------------------------------------------------ */
/* Public links: owner management                                      */
/* ------------------------------------------------------------------ */

/**
 * What the owner sees about a link. The token and URL are included only
 * in the response that created the link: afterwards the server can't
 * produce them (it keeps only the hash).
 */
const toLinkView = (link, token = null) => ({
  _id: link._id,
  note: link.note,
  permission: link.permission,
  includeAttachments: link.includeAttachments,
  expiresAt: link.expiresAt,
  status: linkStatus(link),
  isExpired: link.status === "active" && isExpired(link),
  hint: link.hint,
  opens: link.opens,
  lastOpenedAt: link.lastOpenedAt,
  revokedAt: link.revokedAt,
  createdAt: link.createdAt,
  updatedAt: link.updatedAt,
  ...(token ? { token, url: shareUrl(token) } : {}),
});

const parseLinkPermission = (value, { required = false } = {}) => {
  if (value === undefined && !required) return undefined;
  if (value === "view" || value === "edit") return value;
  throw httpError(400, "Permission must be Viewer or Editor.");
};

const parseBoolean = (value, name) => {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw httpError(400, `${name} must be true or false.`);
  }
  return value;
};

const loadOwnedNote = async (ownerId, noteId) => {
  const note = mongoose.isValidObjectId(String(noteId))
    ? await Note.findOne({ _id: noteId, user: ownerId })
        .select("_id title")
        .lean()
    : null;

  if (!note) throw httpError(404, "Note not found.");
  return note;
};

const loadOwnerActor = async (ownerId) => {
  const actor = await loadActor(ownerId);
  if (!actor) throw httpError(401, "Your account is not active.");
  return actor;
};

const linkSettings = (link) => ({
  permission: link.permission,
  includeAttachments: link.includeAttachments,
  expiresAt: link.expiresAt || null,
});

/**
 * The note's public links, newest first: the current one (active or
 * expired) and recently revoked ones, for the owner only.
 */
const listNoteLinksService = async (ownerId, noteId) => {
  const note = await loadOwnedNote(ownerId, noteId);

  const links = await NoteShareLink.find({ note: note._id, owner: ownerId })
    .sort({ createdAt: -1 })
    .limit(MAX_LINK_HISTORY);

  return links.map((link) => toLinkView(link));
};

/**
 * Create a public link. A note has one active link: creating a new one
 * revokes the previous link in the same step, so its URL stops working
 * at once (use this to rotate a link that was shared too widely).
 * Returns the link with its token and URL; they are not shown again.
 */
const createNoteLinkService = async (
  ownerId,
  noteId,
  { permission, includeAttachments, expiresAt } = {}
) => {
  const note = await loadOwnedNote(ownerId, noteId);
  const actor = await loadOwnerActor(ownerId);

  const settings = {
    permission: parseLinkPermission(permission ?? "view", { required: true }),
    includeAttachments: parseBoolean(includeAttachments, "includeAttachments") ?? true,
    expiresAt: parseExpiry(expiresAt),
  };

  const token = newLinkToken();

  try {
    const link = await runAtomic(async (session) => {
      const previous = await NoteShareLink.findOneAndUpdate(
        { note: note._id, owner: ownerId, status: "active" },
        { $set: { status: "revoked", revokedAt: new Date() } },
        { returnDocument: "after", session }
      );

      const [created] = await NoteShareLink.create(
        [
          {
            note: note._id,
            owner: ownerId,
            tokenHash: hashLinkToken(token),
            hint: token.slice(-4),
            ...settings,
          },
        ],
        { session }
      );

      const base = { note: note._id, actor };

      await recordActivity(
        [
          previous && {
            ...base,
            link: previous._id,
            action: "link_revoked",
            field: "link",
            from: linkSettings(previous),
            meta: { replaced: true },
          },
          {
            ...base,
            link: created._id,
            action: "link_created",
            field: "link",
            to: linkSettings(created),
          },
        ],
        { session }
      );

      return created;
    });

    return toLinkView(link, token);
  } catch (error) {
    // Another request created a link at the same moment
    if (error.code === 11000) {
      throw httpError(409, "A link was just created for this note. Refresh and try again.");
    }
    throw error;
  }
};

const loadOwnedActiveLink = async (ownerId, linkId) => {
  const link = mongoose.isValidObjectId(String(linkId))
    ? await NoteShareLink.findOne({ _id: linkId, owner: ownerId, status: "active" })
    : null;

  if (!link) throw httpError(404, "Link not found or already turned off.");
  return link;
};

/**
 * Change an active link's permission, attachments or expiry. Takes
 * effect on the next request made with the link (every request
 * re-reads it). expiresAt: null removes the expiry; omitted keeps it.
 */
const updateNoteLinkService = async (
  ownerId,
  linkId,
  { permission, includeAttachments, expiresAt } = {}
) => {
  const link = await loadOwnedActiveLink(ownerId, linkId);
  await loadOwnedNote(ownerId, link.note);
  const actor = await loadOwnerActor(ownerId);

  const nextPermission = parseLinkPermission(permission);
  const nextAttachments = parseBoolean(includeAttachments, "includeAttachments");
  const nextExpiry = expiresAt === undefined ? undefined : parseExpiry(expiresAt);

  if (
    nextPermission === undefined &&
    nextAttachments === undefined &&
    nextExpiry === undefined
  ) {
    throw httpError(400, "Nothing to update.");
  }

  const base = { note: link.note, link: link._id, actor };
  const entries = [];
  const set = {};

  if (nextPermission !== undefined && nextPermission !== link.permission) {
    set.permission = nextPermission;
    entries.push({
      ...base,
      action: "link_permission_changed",
      field: "permission",
      from: link.permission,
      to: nextPermission,
    });
  }

  if (
    nextAttachments !== undefined &&
    nextAttachments !== link.includeAttachments
  ) {
    set.includeAttachments = nextAttachments;
    entries.push({
      ...base,
      action: "link_attachments_changed",
      field: "includeAttachments",
      from: link.includeAttachments,
      to: nextAttachments,
    });
  }

  if (nextExpiry !== undefined && !sameTime(link.expiresAt, nextExpiry)) {
    set.expiresAt = nextExpiry;
    entries.push({
      ...base,
      action: "link_expiry_changed",
      field: "expiresAt",
      from: link.expiresAt || null,
      to: nextExpiry,
    });
  }

  if (!entries.length) return toLinkView(link);

  const updated = await runAtomic(async (session) => {
    const saved = await NoteShareLink.findOneAndUpdate(
      { _id: link._id, owner: ownerId, status: "active" },
      { $set: set },
      { returnDocument: "after", runValidators: true, session }
    );

    if (!saved) throw httpError(404, "Link not found or already turned off.");

    await recordActivity(entries, { session });
    return saved;
  });

  return toLinkView(updated);
};

/**
 * Turn a link off for good. The next request with it, including
 * attachment downloads and uploads already in progress, is refused.
 */
const revokeNoteLinkService = async (ownerId, linkId) => {
  if (!mongoose.isValidObjectId(String(linkId))) {
    throw httpError(404, "Link not found or already turned off.");
  }

  const actor = await loadOwnerActor(ownerId);

  const link = await runAtomic(async (session) => {
    const revoked = await NoteShareLink.findOneAndUpdate(
      { _id: linkId, owner: ownerId, status: "active" },
      { $set: { status: "revoked", revokedAt: new Date() } },
      { returnDocument: "after", session }
    );

    if (!revoked) return null;

    await recordActivity(
      {
        note: revoked.note,
        link: revoked._id,
        actor,
        action: "link_revoked",
        field: "link",
        from: linkSettings(revoked),
      },
      { session }
    );

    return revoked;
  });

  if (!link) throw httpError(404, "Link not found or already turned off.");

  return toLinkView(link);
};

module.exports = {
  listNoteLinksService,
  createNoteLinkService,
  updateNoteLinkService,
  revokeNoteLinkService,
  assertCanEdit,
  updateSharedNoteService,
  addSharedAttachmentService,
  replaceSharedAttachmentService,
  deleteSharedAttachmentService,
  getShareActivityService,
  getShareVersionsService,
  getShareVersionService,
  restoreShareVersionService,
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
