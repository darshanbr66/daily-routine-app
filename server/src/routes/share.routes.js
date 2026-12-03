const express = require("express");

const { rateLimit } = require("express-rate-limit");

const router = express.Router();

/**
 * Verification codes, per client IP (see TRUST_PROXY in app.js), on top
 * of the per-email limits in the service. The same message for every
 * email, so it reveals nothing about who has access.
 */
const shareCodeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many code requests from this network. Try again in a few minutes.",
  },
});

// Guessing codes: each code allows 5 attempts; this caps attempts
// across codes and links from one IP
const shareVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many attempts from this network. Try again in a few minutes.",
  },
});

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
  requireShareEditor,
  updateSharedNote,
  uploadSharedAttachment,
  deleteSharedAttachment,
  replaceSharedAttachment,
  getShareActivity,
  getShareVersions,
  getShareVersion,
  restoreShareVersion,
} = require("../controllers/share.controller");

const {
  uploadSingleFile,
} = require("../middleware/upload.middleware");

/**
 * Public (no login required) — must be registered before authenticate
 */
router.get("/public/:token", getPublicShare);
router.post(
  "/public/:token/request-code",
  shareCodeLimiter,
  requestShareCode
);
router.post("/public/:token/verify", shareVerifyLimiter, verifyShareCode);
router.get(
  "/public/:token/attachments/:fileId",
  downloadPublicAttachment
);

/**
 * Collaborators (owner and editors). Editing needs a signed-in,
 * registered account: anonymous and email-code visitors get 401/403.
 * The services re-check the link (expiry, revocation), the account,
 * its editor role and attachment rights on every request.
 */
router.patch("/public/:token/note", authenticate, updateSharedNote);
router.post(
  "/public/:token/attachments",
  authenticate,
  requireShareEditor,
  uploadSingleFile,
  uploadSharedAttachment
);
router.put(
  "/public/:token/attachments/:fileId",
  authenticate,
  requireShareEditor,
  uploadSingleFile,
  replaceSharedAttachment
);
router.delete(
  "/public/:token/attachments/:fileId",
  authenticate,
  deleteSharedAttachment
);

/**
 * History (owner and editors; restore is owner only). Read-only:
 * activity and versions can't be changed or deleted through the API.
 */
router.get("/public/:token/activity", authenticate, getShareActivity);
router.get("/public/:token/versions", authenticate, getShareVersions);
router.get(
  "/public/:token/versions/:revision",
  authenticate,
  getShareVersion
);
router.post(
  "/public/:token/versions/:revision/restore",
  authenticate,
  restoreShareVersion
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
