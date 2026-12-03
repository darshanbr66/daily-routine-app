const {
  createNote,
  getNotes,
  getNoteById,
  updateNote,
  deleteNote,
} = require("../repositories/note.repository");

const Note = require("../models/Note");

const {
  uploadBuffer,
  findFile,
  openDownloadStream,
  deleteFile,
} = require("../config/gridfs");

const {
  deleteSharesForNote,
} = require("./share.service");

const {
  normalizeNoteContent,
} = require("../utils/richText");

const MAX_ATTACHMENTS_PER_NOTE = 10;

/**
 * Attachments are managed only via the
 * attachment endpoints, never via note body.
 */
const stripAttachments = (data = {}) => {
  // eslint-disable-next-line no-unused-vars
  const { attachments, ...rest } = data;
  return rest;
};

/**
 * Body fields allowed on create/update, with content sanitized.
 */
const prepareNoteData = (data = {}) => {
  const rest = stripAttachments(data);
  const content = normalizeNoteContent(rest.content);

  if (content === undefined) {
    delete rest.content;
  } else {
    rest.content = content;
  }

  return rest;
};

/**
 * Create Note
 */
const createNoteService = async (
  userId,
  noteData
) => {
  return await createNote({
    ...prepareNoteData(noteData),
    user: userId,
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
  const note = await getNoteById(
    noteId,
    userId
  );

  if (!note) {
    throw new Error("Note not found.");
  }

  return note;
};

/**
 * Update Note
 */
const updateNoteService = async (
  noteId,
  userId,
  updateData
) => {
  const note = await updateNote(
    noteId,
    userId,
    prepareNoteData(updateData)
  );

  if (!note) {
    throw new Error("Note not found.");
  }

  return note;
};

/**
 * Delete Note
 */
const deleteNoteService = async (
  noteId,
  userId
) => {
  const note = await deleteNote(
    noteId,
    userId
  );

  if (!note) {
    throw new Error("Note not found.");
  }

  // Remove any share link for this note (best effort)
  await deleteSharesForNote(note._id).catch((err) =>
    console.error("Share cleanup failed:", err.message)
  );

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
  if (!file) {
    const error = new Error("No file uploaded.");
    error.status = 400;
    throw error;
  }

  const note = await getNoteByIdService(noteId, userId);

  if ((note.attachments || []).length >= MAX_ATTACHMENTS_PER_NOTE) {
    const error = new Error(
      `A note can have at most ${MAX_ATTACHMENTS_PER_NOTE} attachments.`
    );
    error.status = 400;
    throw error;
  }

  // Multer decodes filenames as latin1; restore UTF-8 names
  const filename = Buffer.from(
    file.originalname,
    "latin1"
  ).toString("utf8");

  const fileId = await uploadBuffer(file.buffer, filename, {
    user: String(userId),
    note: String(note._id),
    mimeType: file.mimetype,
  });

  const updated = await Note.findOneAndUpdate(
    { _id: note._id, user: userId },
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
    { new: true }
  );

  if (!updated) {
    await deleteFile(fileId);
    throw new Error("Note not found.");
  }

  return updated;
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

  const fileInfo = attachment
    ? await findFile(fileId)
    : null;

  if (
    !attachment ||
    !fileInfo ||
    fileInfo.metadata?.user !== String(userId)
  ) {
    throw new Error("Attachment not found.");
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
  const note = await getNoteByIdService(noteId, userId);

  const exists = (note.attachments || []).some(
    (a) => String(a.fileId) === String(fileId)
  );

  if (!exists) {
    throw new Error("Attachment not found.");
  }

  const updated = await Note.findOneAndUpdate(
    { _id: note._id, user: userId },
    { $pull: { attachments: { fileId } } },
    { new: true }
  );

  await deleteFile(fileId);

  return updated;
};

module.exports = {
  addAttachmentService,
  getAttachmentService,
  deleteAttachmentService,
  createNoteService,
  getNotesService,
  getUserNotesService,
  getNoteByIdService,
  updateNoteService,
  deleteNoteService,
};