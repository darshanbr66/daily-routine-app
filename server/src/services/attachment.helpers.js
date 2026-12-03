const Note = require("../models/Note");

const { uploadBuffer, deleteFile } = require("../config/gridfs");
const {
  httpError,
  runAtomic,
  recordActivity,
} = require("./noteHistory.service");

/**
 * Attachment storage shared by the owner's note routes and the shared
 * (editor) routes, so both enforce the same limit the same way.
 * Files are always stored as the owner's, so the owner keeps full access.
 *
 * `activity(note, details)` builds the activity entry; it is written in
 * the same transaction as the note change (when transactions are
 * available). GridFS files are written outside it: a new file is
 * removed again if the change fails, an old one only after it committed.
 */

const MAX_ATTACHMENTS_PER_NOTE = 10;

// Multer decodes filenames as latin1; restore UTF-8 names
const decodeFilename = (file) =>
  Buffer.from(file.originalname, "latin1").toString("utf8");

const findAttachment = (note, fileId) =>
  (note?.attachments || []).find((a) => String(a.fileId) === String(fileId));

const limitError = () =>
  httpError(
    400,
    `A note can have at most ${MAX_ATTACHMENTS_PER_NOTE} attachments.`
  );

const loadNoteAttachments = async (noteId, ownerId) => {
  const note = await Note.findOne({ _id: noteId, user: ownerId })
    .select("attachments")
    .lean()
    .catch(() => null);

  if (!note) throw httpError(404, "Note not found.");
  return note;
};

/**
 * Store a file and add it to the note. The limit is checked again
 * atomically, so parallel uploads can't exceed it.
 * Returns { note, attachment }.
 */
const addAttachment = async ({
  noteId,
  ownerId,
  file,
  metadata = {},
  activity,
}) => {
  if (!file) throw httpError(400, "No file uploaded.");

  const current = await loadNoteAttachments(noteId, ownerId);

  if ((current.attachments || []).length >= MAX_ATTACHMENTS_PER_NOTE) {
    throw limitError();
  }

  const filename = decodeFilename(file);

  const fileId = await uploadBuffer(file.buffer, filename, {
    user: String(ownerId),
    note: String(noteId),
    mimeType: file.mimetype,
    ...metadata,
  });

  const attachment = {
    fileId,
    filename,
    mimeType: file.mimetype,
    size: file.size,
  };

  let note;
  try {
    note = await runAtomic(async (session) => {
      const updated = await Note.findOneAndUpdate(
        {
          _id: noteId,
          user: ownerId,
          [`attachments.${MAX_ATTACHMENTS_PER_NOTE - 1}`]: { $exists: false },
        },
        { $push: { attachments: attachment } },
        { returnDocument: "after", session }
      ).lean();

      if (updated && activity) {
        await recordActivity(activity(updated, { attachment }), { session });
      }
      return updated;
    });
  } catch (error) {
    await deleteFile(fileId).catch(() => {});
    throw error;
  }

  if (!note) {
    await deleteFile(fileId).catch(() => {});
    throw limitError();
  }

  return { note, attachment };
};

/** Returns { note, attachment } (the removed one). */
const removeAttachment = async ({ noteId, ownerId, fileId, activity }) => {
  const current = await loadNoteAttachments(noteId, ownerId);
  const attachment = findAttachment(current, fileId);

  if (!attachment) throw httpError(404, "Attachment not found.");

  const note = await runAtomic(async (session) => {
    const updated = await Note.findOneAndUpdate(
      {
        _id: noteId,
        user: ownerId,
        "attachments.fileId": attachment.fileId,
      },
      { $pull: { attachments: { fileId: attachment.fileId } } },
      { returnDocument: "after", session }
    ).lean();

    if (updated && activity) {
      await recordActivity(activity(updated, { attachment }), { session });
    }
    return updated;
  });

  if (!note) throw httpError(404, "Attachment not found.");

  await deleteFile(attachment.fileId).catch((err) =>
    console.error("Attachment cleanup failed:", err.message)
  );

  return { note, attachment };
};

/**
 * Swap a file for a new one in the same position.
 * Returns { note, previous, attachment }.
 */
const replaceAttachment = async ({
  noteId,
  ownerId,
  fileId,
  file,
  metadata = {},
  activity,
}) => {
  if (!file) throw httpError(400, "No file uploaded.");

  const current = await loadNoteAttachments(noteId, ownerId);
  const previous = findAttachment(current, fileId);

  if (!previous) throw httpError(404, "Attachment not found.");

  const filename = decodeFilename(file);

  const newFileId = await uploadBuffer(file.buffer, filename, {
    user: String(ownerId),
    note: String(noteId),
    mimeType: file.mimetype,
    replaces: String(previous.fileId),
    ...metadata,
  });

  const attachment = {
    fileId: newFileId,
    filename,
    mimeType: file.mimetype,
    size: file.size,
    uploadedAt: new Date(),
  };

  let note;
  try {
    note = await runAtomic(async (session) => {
      const updated = await Note.findOneAndUpdate(
        {
          _id: noteId,
          user: ownerId,
          "attachments.fileId": previous.fileId,
        },
        { $set: { "attachments.$": attachment } },
        { returnDocument: "after", session }
      ).lean();

      if (updated && activity) {
        await recordActivity(activity(updated, { previous, attachment }), {
          session,
        });
      }
      return updated;
    });
  } catch (error) {
    await deleteFile(newFileId).catch(() => {});
    throw error;
  }

  if (!note) {
    // Deleted meanwhile: keep nothing from this request
    await deleteFile(newFileId).catch(() => {});
    throw httpError(404, "Attachment not found.");
  }

  await deleteFile(previous.fileId).catch((err) =>
    console.error("Attachment cleanup failed:", err.message)
  );

  return { note, previous, attachment };
};

const attachmentMeta = (a) => ({
  mimeType: a.mimeType,
  size: a.size,
});

module.exports = {
  MAX_ATTACHMENTS_PER_NOTE,
  findAttachment,
  addAttachment,
  removeAttachment,
  replaceAttachment,
  attachmentMeta,
};
