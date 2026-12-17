const mongoose = require("mongoose");

const Note = require("../models/Note");
const NoteVersion = require("../models/NoteVersion");
const NoteActivity = require("../models/NoteActivity");
const User = require("../models/User");
const NoteLinkEditIp = require("../models/NoteLinkEditIp");
const { IP_RETENTION_DAYS } = require("../models/NoteLinkEditIp");

const {
  normalizeNoteContent,
  toPlainText,
} = require("../utils/richText");

/**
 * Note history: optimistic concurrency for title/content, archived
 * versions and the activity log.
 *
 * Ordering rules, so history never claims something that didn't happen:
 *  - a version snapshot is written before the update that supersedes it;
 *    it is a copy of text that really existed, so it stays correct even
 *    if the update then fails, and it is only listed once superseded
 *  - activity is written only after the change was saved
 */

const MAX_TITLE_LENGTH = 150;
const ACTIVITY_PAGE_SIZE = 20;
const ACTIVITY_MAX_PAGE_SIZE = 50;
const VERSION_LIST_LIMIT = 100;
const MAX_UPDATE_ATTEMPTS = 3;
const SHORT_VALUE_LENGTH = 200;

const ATTACHMENT_ACTIONS = [
  "attachment_uploaded",
  "attachment_deleted",
  "attachment_replaced",
];

const CATEGORIES = Note.schema.path("category").enumValues;
const HEX_COLOR = /^#[0-9a-f]{3,8}$/i;

const httpError = (status, message, extra = {}) => {
  const error = new Error(message);
  error.status = status;
  Object.assign(error, extra);
  return error;
};

const displayName = (user) =>
  user
    ? [user.firstName, user.lastName].filter(Boolean).join(" ") ||
      user.email
    : "Someone";

const short = (value) =>
  typeof value === "string" && value.length > SHORT_VALUE_LENGTH
    ? `${value.slice(0, SHORT_VALUE_LENGTH - 1)}…`
    : value;

/* ------------------------------ Actors ------------------------------ */

/**
 * The person performing a change, always loaded from the database by
 * the id in the verified login token. Inactive/blocked accounts can't
 * act. Returns { id, name, email, avatar } or null.
 */
const loadActor = async (userId) => {
  if (!userId || !mongoose.isValidObjectId(String(userId))) return null;

  const user = await User.findById(userId)
    .select("firstName lastName email avatar status")
    .lean();

  if (!user || ["inactive", "blocked"].includes(user.status)) {
    return null;
  }

  return {
    id: String(user._id),
    name: displayName(user),
    email: user.email,
    avatar: user.avatar || "",
  };
};

/**
 * Someone editing through a public Editor link without signing in.
 * There is no account behind it, so it is never given a person's name
 * or id: history shows "Shared-link editor", and the record keeps the
 * link it came through.
 */
const SHARED_LINK_ACTOR_NAME = "Shared-link editor";

/**
 * request: requestMetadata(req) ({ device, ip }) of the edit, recorded
 * with its activity (device) and, time-limited, apart from it (ip).
 */
const sharedLinkActor = (request = null) => ({
  type: "shared_link",
  id: null,
  name: SHARED_LINK_ACTOR_NAME,
  email: null,
  avatar: "",
  request,
});

const isSharedLinkActor = (actor) => actor?.type === "shared_link";

const actorTypeOf = (actor) =>
  isSharedLinkActor(actor) ? "shared_link" : "user";

/* --------------------------- Transactions --------------------------- */

let transactionSupport = null;

/**
 * Multi-document transactions need a replica set or sharded cluster
 * (MongoDB Atlas always is one). A standalone mongod (some local setups,
 * in-memory test servers) can't run them. Checked once per process;
 * NOTE_TRANSACTIONS=off forces the non-transactional path.
 */
const supportsTransactions = async () => {
  if (process.env.NOTE_TRANSACTIONS === "off") return false;
  if (transactionSupport !== null) return transactionSupport;

  try {
    const hello = await mongoose.connection.db
      .admin()
      .command({ hello: 1 });
    transactionSupport = Boolean(hello.setName || hello.msg === "isdbgrid");
  } catch (error) {
    console.error("Transaction support check failed:", error.message);
    return false; // not cached: try again next time
  }

  if (!transactionSupport) {
    console.warn(
      "MongoDB transactions are not available (standalone server). " +
        "Note changes and their history are written in a safe order " +
        "instead of atomically."
    );
  }

  return transactionSupport;
};

/**
 * Run `work(session)` atomically when the database supports it: the note
 * change, its version snapshot and its activity record commit together
 * or not at all (transient errors are retried by Mongoose).
 * Without transactions `work(null)` runs directly; callers then write in
 * an order that never records something that didn't happen.
 */
const runAtomic = async (work) => {
  if (!(await supportsTransactions())) return work(null);

  let result;
  await mongoose.connection.transaction(async (session) => {
    result = await work(session);
  });
  return result;
};

/**
 * Save activity records for a change.
 *
 * In a transaction (session given) a failure aborts the whole change, so
 * no change is ever saved without its record. Without a transaction the
 * change has already been saved; a failure is logged, not reported as a
 * failed change (that would make the client retry a saved change).
 */
/**
 * The IP of an anonymous public-link edit, stored apart from its
 * activity records with an expiry (see NoteLinkEditIp).
 */
/**
 * The IP of an anonymous public-link edit, stored apart from its
 * activity records with an expiry (see NoteLinkEditIp). One document per
 * request, pointing at the records it produced.
 */
const ipRecordFor = (list, inserted) => {
  const index = list.findIndex(
    (e) => isSharedLinkActor(e.actor) && e.actor.request?.ip
  );
  if (index === -1) return null;

  const { actor } = list[index];

  return {
    note: inserted[index].note,
    link: inserted[index].link || null,
    activities: inserted
      .filter((doc, i) => list[i].actor === actor)
      .map((doc) => doc._id),
    ip: actor.request.ip,
    expiresAt: new Date(Date.now() + IP_RETENTION_DAYS * 24 * 60 * 60 * 1000),
  };
};

const recordActivity = async (entries, { session = null } = {}) => {
  const list = (Array.isArray(entries) ? entries : [entries]).filter(
    Boolean
  );
  if (!list.length) return;

  const docs = list.map((e) => ({
    note: e.note,
    share: e.share || null,
    link: e.link || null,
    actorType: actorTypeOf(e.actor),
    actor: isSharedLinkActor(e.actor) ? null : e.actor.id,
    actorName: e.actor.name,
    // Device details of anonymous link edits (never the IP)
    ...(isSharedLinkActor(e.actor) && e.actor.request?.device
      ? { client: e.actor.request.device }
      : {}),
    action: e.action,
    field: e.field ?? null,
    from: e.from ?? null,
    to: e.to ?? null,
    fromRevision: e.fromRevision ?? null,
    toRevision: e.toRevision ?? null,
    meta: e.meta ?? null,
  }));

  if (session) {
    const inserted = await NoteActivity.insertMany(docs, { ordered: true, session });
    const ipRecord = ipRecordFor(list, inserted);
    if (ipRecord) await NoteLinkEditIp.create([ipRecord], { session });
    return;
  }

  let inserted;
  try {
    inserted = await NoteActivity.insertMany(docs, { ordered: true });
  } catch (error) {
    console.error("Activity record failed:", error.message);
    return;
  }

  // The change and its activity are saved: a failed IP record is only logged
  const ipRecord = ipRecordFor(list, inserted);
  if (ipRecord) {
    await NoteLinkEditIp.create(ipRecord).catch((error) =>
      console.error("Edit IP record failed:", error.message)
    );
  }
};

const encodeCursor = (doc) =>
  Buffer.from(`${doc.createdAt.toISOString()}|${doc._id}`).toString(
    "base64url"
  );

const decodeCursor = (cursor) => {
  if (!cursor || typeof cursor !== "string" || cursor.length > 100) {
    return null;
  }

  const [iso, id] = Buffer.from(cursor, "base64url")
    .toString("utf8")
    .split("|");
  const date = new Date(iso);

  if (Number.isNaN(date.getTime()) || !mongoose.isValidObjectId(id)) {
    throw httpError(400, "Invalid cursor.");
  }

  return { date, id: new mongoose.Types.ObjectId(id) };
};

const maskEmail = (email = "") => {
  const [local, domain] = String(email).split("@");
  if (!domain) return "a guest";
  return `${local.slice(0, 1)}•••@${domain}`;
};

/**
 * Recipient values are stored with their email; only the owner sees it.
 * Everyone else sees the person's name, or a masked email for guests.
 */
const recipientLabel = (value, isOwner) => {
  if (!value || typeof value !== "object") return value;
  if (isOwner) {
    return value.name ? `${value.name} (${value.email})` : value.email;
  }
  return value.name || maskEmail(value.email);
};

/**
 * Device details as shown to the owner. Missing values stay null (the
 * app shows "Not available"); the IP is never part of it.
 */
const clientView = (client) => ({
  deviceType: client?.deviceType ?? null,
  os: client?.os ?? null,
  osVersion: client?.osVersion ?? null,
  browser: client?.browser ?? null,
  browserVersion: client?.browserVersion ?? null,
  location: client?.location
    ? {
        city: client.location.city ?? null,
        region: client.location.region ?? null,
        country: client.location.country ?? null,
      }
    : null,
});

const toActivityView = (doc, { viewerId, isOwner }) => {
  const isRecipient = /^recipient_/.test(doc.action);
  const actor = doc.actor && typeof doc.actor === "object" ? doc.actor : null;

  return {
    id: String(doc._id),
    action: doc.action,
    field: doc.field,
    from: isRecipient ? recipientLabel(doc.from, isOwner) : doc.from,
    to: isRecipient ? recipientLabel(doc.to, isOwner) : doc.to,
    fromRevision: doc.fromRevision,
    toRevision: doc.toRevision,
    meta: doc.meta || null,
    createdAt: doc.createdAt,
    actor: {
      name: doc.actorName,
      avatar: actor?.avatar || "",
      // Records from before actorType existed are all accounts
      type: doc.actorType || "user",
      // Device details of anonymous link edits: the owner only
      ...(isOwner && doc.actorType === "shared_link"
        ? { client: clientView(doc.client) }
        : {}),
      isYou:
        doc.actorType !== "shared_link" &&
        Boolean(viewerId) &&
        Boolean(doc.actor) &&
        String(actor?._id ?? doc.actor) === viewerId,
    },
  };
};

/**
 * Newest first, paginated with an opaque (createdAt, _id) cursor.
 * Attachment entries are hidden when the viewer can't see attachments.
 */
const listActivity = async (
  noteId,
  { cursor, limit, viewerId, isOwner, includeAttachments = true } = {}
) => {
  const pageSize = Math.min(
    Math.max(parseInt(limit, 10) || ACTIVITY_PAGE_SIZE, 1),
    ACTIVITY_MAX_PAGE_SIZE
  );

  const query = { note: noteId };

  if (!includeAttachments) {
    query.action = { $nin: ATTACHMENT_ACTIONS };
  }

  const after = decodeCursor(cursor);
  if (after) {
    query.$or = [
      { createdAt: { $lt: after.date } },
      { createdAt: after.date, _id: { $lt: after.id } },
    ];
  }

  const docs = await NoteActivity.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .limit(pageSize + 1)
    .populate("actor", "avatar")
    .lean();

  const hasMore = docs.length > pageSize;
  const page = hasMore ? docs.slice(0, pageSize) : docs;

  return {
    items: page.map((d) => toActivityView(d, { viewerId, isOwner })),
    nextCursor: hasMore ? encodeCursor(page[page.length - 1]) : null,
  };
};

/* ----------------------------- Versions ----------------------------- */

const revisionOf = (note) => note?.revision || 0;

// Notes from before revisions existed have no field: that is revision 0
const revisionFilter = (revision) =>
  revision === 0
    ? { $or: [{ revision: 0 }, { revision: { $exists: false } }, { revision: null }] }
    : { revision };

/**
 * Archive the note's current title/content as its current revision.
 * Idempotent: a snapshot of a revision is written once.
 */
const archiveCurrentVersion = async (note, session = null) => {
  const doc = {
    note: note._id,
    revision: revisionOf(note),
    title: note.title,
    content: note.content || "",
    author: note.lastEditedBy?.user || null,
    authorName: note.lastEditedBy?.name || null,
    authorType: note.lastEditedBy?.actorType || null,
    savedAt: note.contentUpdatedAt || note.createdAt || null,
    restoredFrom: note.restoredFrom ?? null,
  };

  if (session) {
    // A duplicate-key error would abort the transaction: check first.
    // A concurrent insert of the same revision is a write conflict,
    // which the transaction retries.
    const exists = await NoteVersion.exists({
      note: doc.note,
      revision: doc.revision,
    }).session(session);
    if (!exists) await NoteVersion.create([doc], { session });
    return;
  }

  try {
    await NoteVersion.create(doc);
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
};

const currentVersionView = (note) => ({
  revision: revisionOf(note),
  current: true,
  title: note.title,
  authorName: note.lastEditedBy?.name || null,
  savedAt: note.contentUpdatedAt || note.createdAt,
  restoredFrom: note.restoredFrom ?? null,
});

const listVersions = async (note) => {
  const archived = await NoteVersion.find({
    note: note._id,
    revision: { $lt: revisionOf(note) },
  })
    .sort({ revision: -1 })
    .limit(VERSION_LIST_LIMIT)
    .select("revision title authorName savedAt restoredFrom")
    .lean();

  return [
    currentVersionView(note),
    ...archived.map((v) => ({
      revision: v.revision,
      current: false,
      title: v.title,
      authorName: v.authorName,
      savedAt: v.savedAt,
      restoredFrom: v.restoredFrom ?? null,
    })),
  ];
};

const parseRevision = (raw) => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw httpError(400, "Invalid version.");
  }
  return n;
};

const getVersion = async (note, rawRevision) => {
  const revision = parseRevision(rawRevision);

  if (revision === revisionOf(note)) {
    return { ...currentVersionView(note), content: note.content || "" };
  }

  const version =
    revision < revisionOf(note)
      ? await NoteVersion.findOne({ note: note._id, revision }).lean()
      : null;

  if (!version) {
    throw httpError(404, "Version not found.");
  }

  return {
    revision: version.revision,
    current: false,
    title: version.title,
    content: version.content,
    authorName: version.authorName,
    savedAt: version.savedAt,
    restoredFrom: version.restoredFrom ?? null,
  };
};

/* ------------------------------ Changes ----------------------------- */

const EDITABLE_FIELDS = ["title", "content", "category", "color", "isPinned"];

/**
 * Validate and normalize the editable fields present in `data`.
 * Anything not listed in `allowed` is ignored (never mass-assigned).
 */
const normalizeChanges = (data = {}, allowed = EDITABLE_FIELDS) => {
  const out = {};

  if (allowed.includes("title") && data.title !== undefined) {
    const title = String(data.title ?? "").trim();
    if (!title) throw httpError(400, "Title is required.");
    if (title.length > MAX_TITLE_LENGTH) {
      throw httpError(
        400,
        `Title cannot exceed ${MAX_TITLE_LENGTH} characters.`
      );
    }
    out.title = title;
  }

  if (allowed.includes("content") && data.content !== undefined) {
    out.content = normalizeNoteContent(data.content);
  }

  if (allowed.includes("category") && data.category !== undefined) {
    if (!CATEGORIES.includes(data.category)) {
      throw httpError(400, "Invalid category.");
    }
    out.category = data.category;
  }

  if (allowed.includes("color") && data.color !== undefined) {
    const color = String(data.color ?? "").trim();
    if (!HEX_COLOR.test(color)) {
      throw httpError(400, "Invalid colour.");
    }
    out.color = color;
  }

  if (allowed.includes("isPinned") && data.isPinned !== undefined) {
    out.isPinned = data.isPinned === true || data.isPinned === "true";
  }

  return out;
};

/** Only the fields whose value really differs from the note. */
const diffChanges = (note, changes) => {
  const diff = {};

  for (const [key, value] of Object.entries(changes)) {
    const current = note[key];

    if (key === "color") {
      if (String(current || "").toLowerCase() !== value.toLowerCase()) {
        diff.color = value;
      }
    } else if (key === "isPinned") {
      if (Boolean(current) !== value) diff.isPinned = value;
    } else if (key === "content") {
      const stored = current || "";
      // Stored text from before sanitizing existed may differ only in
      // formatting noise; that is not a change
      if (stored !== value && normalizeNoteContent(stored) !== value) {
        diff.content = value;
      }
    } else if (current !== value) {
      diff[key] = value;
    }
  }

  return diff;
};

const RETRY = Symbol("retry");

const conflictError = (note) =>
  httpError(
    409,
    `This note was changed by ${
      note.lastEditedBy?.name || "someone else"
    } after you opened it. Your changes were not saved.`,
    {
      code: "NOTE_CONFLICT",
      latest: {
        title: note.title,
        content: note.content || "",
        revision: revisionOf(note),
        updatedAt: note.contentUpdatedAt || note.updatedAt,
        editedBy: note.lastEditedBy?.name || null,
      },
    }
  );

const parseBaseRevision = (raw) => {
  if (raw === undefined || raw === null || raw === "") return undefined;
  return parseRevision(raw);
};

const plainLength = (content) => toPlainText(content || "").length;

const activityFor = ({
  before,
  after,
  diff,
  actor,
  share,
  link,
  restoredFrom,
}) => {
  const base = {
    note: after._id,
    share: share?._id || share || null,
    link: link?._id || link || null,
    actor,
  };
  const fromRevision = revisionOf(before);
  const toRevision = revisionOf(after);
  const entries = [];

  if (restoredFrom !== null && restoredFrom !== undefined) {
    entries.push({
      ...base,
      action: "version_restored",
      field: "content",
      fromRevision,
      toRevision,
      meta: { restoredRevision: restoredFrom },
    });
  } else {
    if ("title" in diff) {
      entries.push({
        ...base,
        action: "title_changed",
        field: "title",
        from: before.title,
        to: after.title,
        fromRevision,
        toRevision,
      });
    }
    if ("content" in diff) {
      entries.push({
        ...base,
        action: "content_changed",
        field: "content",
        fromRevision,
        toRevision,
        meta: {
          charsBefore: plainLength(before.content),
          charsAfter: plainLength(after.content),
        },
      });
    }
  }

  if ("category" in diff) {
    entries.push({
      ...base,
      action: "category_changed",
      field: "category",
      from: before.category,
      to: after.category,
    });
  }
  if ("color" in diff) {
    entries.push({
      ...base,
      action: "color_changed",
      field: "color",
      from: before.color,
      to: after.color,
    });
  }
  if ("isPinned" in diff) {
    entries.push({
      ...base,
      action: "pin_changed",
      field: "isPinned",
      from: Boolean(before.isPinned),
      to: Boolean(after.isPinned),
    });
  }

  return entries;
};

/**
 * Apply changes to a note on behalf of `actor`.
 *
 * - Only fields that really change are written; no-op saves record nothing.
 * - Title/content changes bump the revision. When baseRevision is given
 *   and the note has moved on, a 409 with the latest text is returned
 *   instead of overwriting. Without baseRevision (older clients) the
 *   update is still atomic against the revision it read.
 */
const applyNoteChanges = async ({
  noteId,
  ownerId,
  actor,
  share = null,
  link = null,
  data,
  baseRevision,
  allowed = EDITABLE_FIELDS,
  restoredFrom = null,
}) => {
  if (!actor) throw httpError(401, "Sign in to make changes.");

  const changes = normalizeChanges(data, allowed);
  const base = parseBaseRevision(baseRevision);

  if (!mongoose.isValidObjectId(String(noteId))) {
    throw httpError(404, "Note not found.");
  }

  for (let attempt = 0; attempt < MAX_UPDATE_ATTEMPTS; attempt += 1) {
    const outcome = await runAtomic(async (session) => {
      const current = await Note.findOne({ _id: noteId, user: ownerId })
        .session(session)
        .lean();

      if (!current) throw httpError(404, "Note not found.");

      const currentRevision = revisionOf(current);
      const diff = diffChanges(current, changes);
      const textChanged = "title" in diff || "content" in diff;

      if (textChanged && base !== undefined && base !== currentRevision) {
        throw conflictError(current);
      }

      if (!Object.keys(diff).length) {
        return { note: current, changed: [] };
      }

      const set = { ...diff };
      const update = { $set: set };

      if (textChanged) {
        // Before the update: a snapshot of text that really existed
        await archiveCurrentVersion(current, session);
        update.$inc = { revision: 1 };
        set.lastEditedBy = {
          user: isSharedLinkActor(actor) ? null : actor.id,
          name: actor.name,
          actorType: actorTypeOf(actor),
        };
        set.contentUpdatedAt = new Date();
        set.restoredFrom = restoredFrom ?? null;
      }

      const note = await Note.findOneAndUpdate(
        { _id: current._id, user: ownerId, ...revisionFilter(currentRevision) },
        update,
        { returnDocument: "after", runValidators: true, session }
      ).lean();

      // Someone saved in between: re-check against the newer text
      if (!note) return RETRY;

      await recordActivity(
        activityFor({
          before: current,
          after: note,
          diff,
          actor,
          share,
          link,
          restoredFrom,
        }),
        { session }
      );

      return { note, changed: Object.keys(diff) };
    });

    if (outcome !== RETRY) return outcome;
  }

  const latest = await Note.findOne({ _id: noteId, user: ownerId }).lean();
  if (!latest) throw httpError(404, "Note not found.");
  throw conflictError(latest);
};

/**
 * Restore an older revision's title/content as a new revision.
 * Nothing is overwritten: the current text is archived first.
 */
const restoreVersion = async ({
  note,
  revision,
  actor,
  share,
  link = null,
  baseRevision,
}) => {
  const target = parseRevision(revision);

  if (target >= revisionOf(note)) {
    throw httpError(400, "Choose an earlier version to restore.");
  }

  const version = await NoteVersion.findOne({
    note: note._id,
    revision: target,
  }).lean();

  if (!version) throw httpError(404, "Version not found.");

  const result = await applyNoteChanges({
    noteId: note._id,
    ownerId: note.user,
    actor,
    share,
    link,
    data: { title: version.title, content: version.content },
    baseRevision: baseRevision ?? revisionOf(note),
    allowed: ["title", "content"],
    restoredFrom: target,
  });

  if (!result.changed.length) {
    throw httpError(400, "The note already matches this version.");
  }

  return result;
};

/** Initial state of a new note. */
const initialNoteFields = (actor) => ({
  revision: 0,
  lastEditedBy: { user: actor.id, name: actor.name },
  contentUpdatedAt: new Date(),
});

/**
 * History is private note data (titles, filenames, full past text): it
 * goes when the owner deletes the note. The only way history is removed.
 */
const purgeNoteHistory = async (noteId, session = null) => {
  await NoteActivity.deleteMany({ note: noteId }, { session });
  await NoteLinkEditIp.deleteMany({ note: noteId }, { session });
  await NoteVersion.deleteMany({ note: noteId }, { session });
};

module.exports = {
  ATTACHMENT_ACTIONS,
  EDITABLE_FIELDS,
  httpError,
  displayName,
  maskEmail,
  short,
  loadActor,
  SHARED_LINK_ACTOR_NAME,
  sharedLinkActor,
  isSharedLinkActor,
  runAtomic,
  recordActivity,
  listActivity,
  listVersions,
  getVersion,
  revisionOf,
  normalizeChanges,
  applyNoteChanges,
  restoreVersion,
  initialNoteFields,
  purgeNoteHistory,
};
