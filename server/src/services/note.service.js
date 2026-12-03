const {
  getNotes,
  getNoteById,
} = require("../repositories/note.repository");

const mongoose = require("mongoose");

const Note = require("../models/Note");
const NoteDeletionLog = require("../models/NoteDeletionLog");

const {
  findFile,
  openDownloadStream,
  deleteFile,
} = require("../config/gridfs");

const {
  deleteSharesForNote,
} = require("./share.service");

const {
  httpError,
  loadActor,
  runAtomic,
  recordActivity,
  normalizeChanges,
  applyNoteChanges,
  initialNoteFields,
  purgeNoteHistory,
} = require("./noteHistory.service");

const {
  addAttachment,
  removeAttachment,
  replaceAttachment,
  attachmentMeta,
} = require("./attachment.helpers");

/**
 * The note owner, as an actor for the activity log.
 */
const ownerActor = async (userId) => {
  const actor = await loadActor(userId);
  if (!actor) throw httpError(401, "Your account is not active.");
  return actor;
};

/**
 * Create Note
 * Only editable fields are taken from the body; attachments are added
 * through the attachment endpoints.
 */
const createNoteService = async (
  userId,
  noteData = {}
) => {
  if (noteData.title === undefined) {
    throw httpError(400, "Title is required.");
  }

  const actor = await ownerActor(userId);

  const data = {
    ...normalizeChanges(noteData),
    ...initialNoteFields(actor),
    user: userId,
  };

  // The note and its "created" record are saved together
  return runAtomic(async (session) => {
    const [note] = await Note.create([data], { session });

    await recordActivity(
      {
        note: note._id,
        actor,
        action: "note_created",
        to: note.title,
      },
      { session }
    );

    return note;
  });
};

/**
 * Get All Notes
 */
const getNotesService = async (
  userId,
  filters
) => {
  return await getNotes(userId, filters);
};

/**
 * Get Single Note
 */
const getNoteByIdService = async (
  noteId,
  userId
) => {
  const note = mongoose.isValidObjectId(String(noteId))
    ? await getNoteById(noteId, userId)
    : null;

  if (!note) {
    throw httpError(404, "Note not found.");
  }

  return note;
};

/**
 * Update Note
 * updateData.baseRevision (optional): the revision the edit started
 * from; a 409 is returned if someone saved a newer title/content since.
 */
const updateNoteService = async (
  noteId,
  userId,
  updateData = {}
) => {
  const actor = await ownerActor(userId);

  const { note } = await applyNoteChanges({
    noteId,
    ownerId: userId,
    actor,
    data: updateData,
    baseRevision: updateData.baseRevision,
  });

  return note;
};

/**
 * Delete Note
 *
 * The note, its share link (and email codes) and its history are removed
 * together, and a minimal deletion record is written (one transaction
 * when available). Stored files are removed
 * afterwards, so a failed delete never leaves a note without its files.
 */
const deleteNoteService = async (
  noteId,
  userId
) => {
  const note = await runAtomic(async (session) => {
    const deleted = await Note.findOneAndDelete(
      { _id: noteId, user: userId },
      { session }
    ).catch((error) => {
      if (error.name === "CastError") return null;
      throw error;
    });

    if (!deleted) return null;

    // Without a transaction the note is already gone: clean up what we
    // can and log the rest, rather than report a failed delete
    const step = (promise, what) =>
      session
        ? promise
        : promise.catch((err) =>
            console.error(`${what} cleanup failed:`, err.message)
          );

    await step(deleteSharesForNote(deleted._id, session), "Share");
    await step(purgeNoteHistory(deleted._id, session), "History");

    // The only trace kept: which note, whose, deleted by whom and when
    await step(
      NoteDeletionLog.create(
        [{ note: deleted._id, owner: deleted.user, deletedBy: userId }],
        { session }
      ),
      "Deletion log"
    );

    return deleted;
  });

  if (!note) {
    throw httpError(404, "Note not found.");
  }

  // Clean up stored files (best effort)
  await Promise.all(
    (note.attachments || []).map((a) =>
      deleteFile(a.fileId).catch((err) =>
        console.error("Attachment cleanup failed:", err.message)
      )
    )
  );

  return note;
};

const getUserNotesService = async (
  userId,
  filters = {}
) => {
  return await getNotes(userId, filters);
};

/**
 * Upload Attachment
 */
const addAttachmentService = async (
  noteId,
  userId,
  file
) => {
  const actor = await ownerActor(userId);

  const { note } = await addAttachment({
    noteId,
    ownerId: userId,
    file,
    activity: (updated, { attachment }) => ({
      note: updated._id,
      actor,
      action: "attachment_uploaded",
      field: "attachments",
      to: attachment.filename,
      meta: attachmentMeta(attachment),
    }),
  });

  return note;
};

/**
 * Replace Attachment (new file in the same place)
 */
const replaceAttachmentService = async (
  noteId,
  userId,
  fileId,
  file
) => {
  const actor = await ownerActor(userId);

  const { note } = await replaceAttachment({
    noteId,
    ownerId: userId,
    fileId,
    file,
    activity: (updated, { previous, attachment }) => ({
      note: updated._id,
      actor,
      action: "attachment_replaced",
      field: "attachments",
      from: previous.filename,
      to: attachment.filename,
      meta: attachmentMeta(attachment),
    }),
  });

  return note;
};

/**
 * Get Attachment (for download)
 */
const getAttachmentService = async (
  noteId,
  userId,
  fileId
) => {
  const note = await getNoteByIdService(noteId, userId);

  const attachment = (note.attachments || []).find(
    (a) => String(a.fileId) === String(fileId)
  );

  const fileInfo =
    attachment && mongoose.isValidObjectId(String(fileId))
      ? await findFile(fileId)
      : null;

  if (
    !attachment ||
    !fileInfo ||
    fileInfo.metadata?.user !== String(userId)
  ) {
    throw httpError(404, "Attachment not found.");
  }

  return {
    attachment,
    stream: openDownloadStream(fileId),
  };
};

/**
 * Delete Attachment
 */
const deleteAttachmentService = async (
  noteId,
  userId,
  fileId
) => {
  const actor = await ownerActor(userId);

  const { note } = await removeAttachment({
    noteId,
    ownerId: userId,
    fileId,
    activity: (updated, { attachment }) => ({
      note: updated._id,
      actor,
      action: "attachment_deleted",
      field: "attachments",
      from: attachment.filename,
      meta: attachmentMeta(attachment),
    }),
  });

  return note;
};

module.exports = {
  addAttachmentService,
  replaceAttachmentService,
  getAttachmentService,
  deleteAttachmentService,
  createNoteService,
  getNotesService,
  getUserNotesService,
  getNoteByIdService,
  updateNoteService,
  deleteNoteService,
};
