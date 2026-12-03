const {
  createNoteService,
  getNotesService,
  getNoteByIdService,
  updateNoteService,
  deleteNoteService,
  addAttachmentService,
  getAttachmentService,
  deleteAttachmentService,
  replaceAttachmentService,
} = require("../services/note.service");

// Internal error details stay in the server log
const publicMessage = (error) =>
  (error.status || 500) >= 500
    ? "Something went wrong. Please try again."
    : error.message;

/**
 * Error body; a 409 edit conflict also carries the latest saved text
 * so the client can show it instead of overwriting it.
 */
const errorBody = (error) => {
  const body = {
    success: false,
    message: publicMessage(error),
  };

  if (error.code === "NOTE_CONFLICT") {
    body.code = error.code;
    body.latest = error.latest;
  }

  return body;
};

/**
 * Create Note
 * POST /api/v1/notes
 */
const createNote = async (req, res) => {
  try {
    const note = await createNoteService(
      req.user.id,
      req.body
    );

    return res.status(201).json({
      success: true,
      message: "Note created successfully.",
      data: note,
    });
  } catch (error) {
    console.error(error);

    return res.status(error.status || 500).json({
      success: false,
      message: publicMessage(error),
    });
  }
};

/**
 * Get All Notes
 * GET /api/v1/notes
 */
const getNotes = async (req, res) => {
  try {
    const notes = await getNotesService(
      req.user.id,
      req.query
    );

    return res.status(200).json({
      success: true,
      count: notes.length,
      data: notes,
    });
  } catch (error) {
    console.error(error);

    return res.status(error.status || 500).json({
      success: false,
      message: publicMessage(error),
    });
  }
};

/**
 * Get Single Note
 * GET /api/v1/notes/:id
 */
const getNoteById = async (req, res) => {
  try {
    const note = await getNoteByIdService(
      req.params.id,
      req.user.id
    );

    return res.status(200).json({
      success: true,
      data: note,
    });
  } catch (error) {
    console.error(error);

    return res.status(error.status || 500).json({
      success: false,
      message: publicMessage(error),
    });
  }
};

/**
 * Update Note
 * PUT /api/v1/notes/:id
 */
const updateNote = async (req, res) => {
  try {
    const note = await updateNoteService(
      req.params.id,
      req.user.id,
      req.body
    );

    return res.status(200).json({
      success: true,
      message: "Note updated successfully.",
      data: note,
    });
  } catch (error) {
    console.error(error);

    return res.status(error.status || 500).json(errorBody(error));
  }
};

/**
 * Delete Note
 * DELETE /api/v1/notes/:id
 */
const deleteNote = async (req, res) => {
  try {
    await deleteNoteService(
      req.params.id,
      req.user.id
    );

    return res.status(200).json({
      success: true,
      message: "Note deleted successfully.",
    });
  } catch (error) {
    console.error(error);

    return res.status(error.status || 500).json({
      success: false,
      message: publicMessage(error),
    });
  }
};

/**
 * Upload Attachment
 * POST /api/v1/notes/:id/attachments  (multipart, field "file")
 */
const uploadAttachment = async (req, res) => {
  try {
    const note = await addAttachmentService(
      req.params.id,
      req.user.id,
      req.file
    );

    return res.status(201).json({
      success: true,
      message: "File uploaded successfully.",
      data: note,
    });
  } catch (error) {
    console.error(error);

    return res.status(error.status || 500).json({
      success: false,
      message: publicMessage(error),
    });
  }
};

/**
 * Replace Attachment
 * PUT /api/v1/notes/:id/attachments/:fileId  (multipart, field "file")
 */
const replaceAttachment = async (req, res) => {
  try {
    const note = await replaceAttachmentService(
      req.params.id,
      req.user.id,
      req.params.fileId,
      req.file
    );

    return res.status(200).json({
      success: true,
      message: "File replaced successfully.",
      data: note,
    });
  } catch (error) {
    console.error(error);

    return res.status(error.status || 500).json(errorBody(error));
  }
};

/**
 * Download Attachment
 * GET /api/v1/notes/:id/attachments/:fileId
 */
const downloadAttachment = async (req, res) => {
  try {
    const { attachment, stream } =
      await getAttachmentService(
        req.params.id,
        req.user.id,
        req.params.fileId
      );

    res.setHeader("Content-Type", attachment.mimeType);
    res.setHeader(
      "Content-Disposition",
      `inline; filename*=UTF-8''${encodeURIComponent(attachment.filename)}`
    );

    stream.on("error", (err) => {
      console.error(err);
      if (!res.headersSent) {
        res.status(404).json({
          success: false,
          message: "Attachment not found.",
        });
      } else {
        res.end();
      }
    });

    stream.pipe(res);
  } catch (error) {
    console.error(error);

    return res.status(error.status || 500).json({
      success: false,
      message: publicMessage(error),
    });
  }
};

/**
 * Delete Attachment
 * DELETE /api/v1/notes/:id/attachments/:fileId
 */
const removeAttachment = async (req, res) => {
  try {
    const note = await deleteAttachmentService(
      req.params.id,
      req.user.id,
      req.params.fileId
    );

    return res.status(200).json({
      success: true,
      message: "File deleted successfully.",
      data: note,
    });
  } catch (error) {
    console.error(error);

    return res.status(error.status || 500).json({
      success: false,
      message: publicMessage(error),
    });
  }
};

module.exports = {
  uploadAttachment,
  replaceAttachment,
  downloadAttachment,
  removeAttachment,
  createNote,
  getNotes,
  getNoteById,
  updateNote,
  deleteNote,
};