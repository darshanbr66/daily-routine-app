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

/**
 * Every request made with a link token (public links and share links):
 * a generous overall cap per IP...
 */
const shareLinkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests from this network. Try again in a few minutes.",
  },
});

/**
 * ...and a tight one on failed lookups (unknown, revoked or expired
 * links), so tokens can't be guessed: only 404/410 answers count.
 * Tokens have 256 bits (192 for older share links), so this is a
 * second line of defence, not the first.
 */
const LINK_FAILURE_STATUSES = new Set([404, 410]);

const shareLinkFailureLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req, res) => !LINK_FAILURE_STATUSES.has(res.statusCode),
  message: {
    success: false,
    message: "Too many invalid links from this network. Try again in a few minutes.",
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
  listNoteLinks,
  createNoteLink,
  updateNoteLink,
  revokeNoteLink,
} = require("../controllers/share.controller");

const {
  uploadSingleFile,
} = require("../middleware/upload.middleware");

/**
 * Public (no login required) — must be registered before authenticate
 */
router.use("/public/:token", shareLinkLimiter, shareLinkFailureLimiter);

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
 * Collaborators (owner and editors).
 *  - share links ("Only people I add"): editing needs a signed-in,
 *    registered account added as an editor; anonymous and email-code
 *    visitors get 401/403
 *  - public Editor links: anyone with the link, no sign-in; recorded as
 *    "Shared-link editor"
 * No authenticate middleware here: the services identify the caller
 * (a valid login token is used when sent) and re-check the link
 * (revocation, expiry, permission), the role and attachment rights on
 * every request.
 */
router.patch("/public/:token/note", updateSharedNote);
router.post(
  "/public/:token/attachments",
  requireShareEditor,
  uploadSingleFile,
  uploadSharedAttachment
);
router.put(
  "/public/:token/attachments/:fileId",
  requireShareEditor,
  uploadSingleFile,
  replaceSharedAttachment
);
router.delete(
  "/public/:token/attachments/:fileId",
  deleteSharedAttachment
);

/**
 * History (owner and people added as editors; restore is owner only;
 * not for anonymous public-link visitors). Read-only: activity and
 * versions can't be changed or deleted through the API.
 */
router.get("/public/:token/activity", getShareActivity);
router.get("/public/:token/versions", getShareVersions);
router.get("/public/:token/versions/:revision", getShareVersion);
router.post(
  "/public/:token/versions/:revision/restore",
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

// Public links ("Anyone with the link"), owner only
router.get("/note/:noteId/links", listNoteLinks);
router.post("/note/:noteId/links", createNoteLink);
router.patch("/links/:linkId", updateNoteLink);
router.delete("/links/:linkId", revokeNoteLink);

router.delete("/:id", deleteShare);

module.exports = router;
