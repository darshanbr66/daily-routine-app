const express = require("express");

const router = express.Router();

const {
  authenticate,
} = require("../middleware/auth.middleware");

const {
  upsertShare,
  getShareForNote,
  getSentShares,
  deleteShare,
  getReceivedShares,
  getPublicShare,
  requestShareCode,
  verifyShareCode,
  downloadPublicAttachment,
} = require("../controllers/share.controller");

/**
 * Public (no login required) — must be registered before authenticate
 */
router.get("/public/:token", getPublicShare);
router.post("/public/:token/request-code", requestShareCode);
router.post("/public/:token/verify", verifyShareCode);
router.get(
  "/public/:token/attachments/:fileId",
  downloadPublicAttachment
);

/**
 * Authenticated
 */
router.use(authenticate);

router.post("/", upsertShare);
router.get("/sent", getSentShares);
router.get("/received", getReceivedShares);
router.get("/note/:noteId", getShareForNote);
router.delete("/:id", deleteShare);

module.exports = router;
