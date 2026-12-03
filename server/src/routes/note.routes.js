const express = require("express");

const router = express.Router();

const {
  authenticate,
} = require("../middleware/auth.middleware");

const {
  createNote,
  getNotes,
  getNoteById,
  updateNote,
  deleteNote,
  uploadAttachment,
  downloadAttachment,
  removeAttachment,
  replaceAttachment,
} = require("../controllers/note.controller");

const {
  uploadSingleFile,
} = require("../middleware/upload.middleware");

/**
 * All note routes require authentication
 */
router.use(authenticate);

/**
 * Create & Get All
 */
router
  .route("/")
  .post(createNote)
  .get(getNotes);

/**
 * Get One / Update / Delete
 */
router
  .route("/:id")
  .get(getNoteById)
  .put(updateNote)
  .delete(deleteNote);

/**
 * Attachments
 */
router.post(
  "/:id/attachments",
  uploadSingleFile,
  uploadAttachment
);

router
  .route("/:id/attachments/:fileId")
  .get(downloadAttachment)
  .put(uploadSingleFile, replaceAttachment)
  .delete(removeAttachment);

module.exports = router;