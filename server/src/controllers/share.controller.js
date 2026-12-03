const { resolveUser } = require("../middleware/auth.middleware");

const {
  upsertShareService,
  getShareForNoteService,
  getSentSharesService,
  deleteShareService,
  getReceivedSharesService,
  getPublicShareService,
  requestShareCodeService,
  verifyShareCodeService,
  getPublicAttachmentService,
  assertCanEdit,
  updateSharedNoteService,
  addSharedAttachmentService,
  deleteSharedAttachmentService,
  replaceSharedAttachmentService,
  getShareActivityService,
  getShareVersionsService,
  getShareVersionService,
  restoreShareVersionService,
} = require("../services/share.service");

const sendError = (res, error, fallback = 500) => {
  if (!error.status || error.status >= 500) {
    console.error(error);
  }

  const body = {
    success: false,
    // Internal error details stay in the server log
    message:
      (error.status || fallback) >= 500
        ? "Something went wrong. Please try again."
        : error.message || "Something went wrong.",
  };

  if (error.requiresVerification) {
    body.requiresVerification = true;
    body.ownerName = error.ownerName;
  }

  // Edit conflict: the latest saved text, so nothing is overwritten
  if (error.code === "NOTE_CONFLICT") {
    body.code = error.code;
    body.latest = error.latest;
  }

  return res.status(error.status || fallback).json(body);
};

/**
 * Public routes: identify a logged-in user if a valid token for an
 * active account is sent, otherwise continue anonymously. Never 401.
 */
const getViewer = async (req) => {
  const viewer = {
    viewerToken: req.headers["x-share-viewer"] || null,
  };

  const authHeader = req.headers.authorization;

  if (authHeader?.startsWith("Bearer ")) {
    const user = await resolveUser(authHeader.split(" ")[1]);
    if (user) {
      viewer.user = { id: user.id, email: user.email };
    }
  }

  return viewer;
};

/* ------------------------------- Owner ------------------------------- */

/**
 * Create / update share for a note
 * POST /api/v1/shares
 */
const upsertShare = async (req, res) => {
  try {
    const share = await upsertShareService(
      req.user.id,
      req.user.email,
      req.body
    );

    return res.status(200).json({
      success: true,
      message: "Share settings saved.",
      data: share,
    });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * GET /api/v1/shares/note/:noteId
 */
const getShareForNote = async (req, res) => {
  try {
    const share = await getShareForNoteService(
      req.user.id,
      req.params.noteId
    );

    return res.status(200).json({ success: true, data: share });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * GET /api/v1/shares/sent
 */
const getSentShares = async (req, res) => {
  try {
    const shares = await getSentSharesService(req.user.id);

    return res.status(200).json({
      success: true,
      count: shares.length,
      data: shares,
    });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * DELETE /api/v1/shares/:id   (stop sharing)
 */
const deleteShare = async (req, res) => {
  try {
    await deleteShareService(req.user.id, req.params.id);

    return res.status(200).json({
      success: true,
      message: "Sharing stopped. The link no longer works.",
    });
  } catch (error) {
    return sendError(res, error);
  }
};

/* ----------------------------- Recipient ----------------------------- */

/**
 * GET /api/v1/shares/received
 */
const getReceivedShares = async (req, res) => {
  try {
    const shares = await getReceivedSharesService(
      req.user.id,
      req.user.email
    );

    return res.status(200).json({
      success: true,
      count: shares.length,
      data: shares,
    });
  } catch (error) {
    return sendError(res, error);
  }
};

/* ------------------------------- Public ------------------------------ */

/**
 * GET /api/v1/shares/public/:token
 */
const getPublicShare = async (req, res) => {
  try {
    const data = await getPublicShareService(
      req.params.token,
      await getViewer(req)
    );

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * POST /api/v1/shares/public/:token/request-code  { email }
 */
const requestShareCode = async (req, res) => {
  try {
    await requestShareCodeService(req.params.token, req.body?.email);

    return res.status(200).json({
      success: true,
      message:
        "If this email has access, a verification code has been sent.",
    });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * POST /api/v1/shares/public/:token/verify  { email, code }
 */
const verifyShareCode = async (req, res) => {
  try {
    const viewerToken = await verifyShareCodeService(
      req.params.token,
      req.body?.email,
      req.body?.code
    );

    return res.status(200).json({
      success: true,
      message: "Email verified.",
      viewerToken,
    });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * GET /api/v1/shares/public/:token/attachments/:fileId
 */
const downloadPublicAttachment = async (req, res) => {
  try {
    const { attachment, stream } = await getPublicAttachmentService(
      req.params.token,
      await getViewer(req),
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
    return sendError(res, error);
  }
};

/* ------------------------------- Editor ------------------------------ */

/**
 * Runs before the upload middleware so a file is never read into
 * memory for a request that isn't allowed to upload.
 * The services check the share again on every operation.
 */
const requireShareEditor = async (req, res, next) => {
  try {
    await assertCanEdit(req.params.token, await getViewer(req), {
      attachments: true,
    });
    return next();
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * PATCH /api/v1/shares/public/:token/note  { title?, content? }
 */
const updateSharedNote = async (req, res) => {
  try {
    const data = await updateSharedNoteService(
      req.params.token,
      await getViewer(req),
      req.body
    );

    return res.status(200).json({
      success: true,
      message: "Note updated.",
      data,
    });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * POST /api/v1/shares/public/:token/attachments  (multipart, field "file")
 */
const uploadSharedAttachment = async (req, res) => {
  try {
    const data = await addSharedAttachmentService(
      req.params.token,
      await getViewer(req),
      req.file
    );

    return res.status(201).json({
      success: true,
      message: "File uploaded successfully.",
      data,
    });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * DELETE /api/v1/shares/public/:token/attachments/:fileId
 */
const deleteSharedAttachment = async (req, res) => {
  try {
    const data = await deleteSharedAttachmentService(
      req.params.token,
      await getViewer(req),
      req.params.fileId
    );

    return res.status(200).json({
      success: true,
      message: "File deleted successfully.",
      data,
    });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * PUT /api/v1/shares/public/:token/attachments/:fileId  (multipart, "file")
 */
const replaceSharedAttachment = async (req, res) => {
  try {
    const data = await replaceSharedAttachmentService(
      req.params.token,
      await getViewer(req),
      req.params.fileId,
      req.file
    );

    return res.status(200).json({
      success: true,
      message: "File replaced successfully.",
      data,
    });
  } catch (error) {
    return sendError(res, error);
  }
};

/* ------------------------------ History ------------------------------ */

/**
 * GET /api/v1/shares/public/:token/activity?cursor=&limit=
 */
const getShareActivity = async (req, res) => {
  try {
    const data = await getShareActivityService(
      req.params.token,
      await getViewer(req),
      { cursor: req.query.cursor, limit: req.query.limit }
    );

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * GET /api/v1/shares/public/:token/versions
 */
const getShareVersions = async (req, res) => {
  try {
    const data = await getShareVersionsService(
      req.params.token,
      await getViewer(req)
    );

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * GET /api/v1/shares/public/:token/versions/:revision
 */
const getShareVersion = async (req, res) => {
  try {
    const data = await getShareVersionService(
      req.params.token,
      await getViewer(req),
      req.params.revision
    );

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, error);
  }
};

/**
 * POST /api/v1/shares/public/:token/versions/:revision/restore
 * { baseRevision? }  (owner only)
 */
const restoreShareVersion = async (req, res) => {
  try {
    const data = await restoreShareVersionService(
      req.params.token,
      await getViewer(req),
      req.params.revision,
      req.body
    );

    return res.status(200).json({
      success: true,
      message: "Version restored.",
      data,
    });
  } catch (error) {
    return sendError(res, error);
  }
};

module.exports = {
  replaceSharedAttachment,
  getShareActivity,
  getShareVersions,
  getShareVersion,
  restoreShareVersion,
  requireShareEditor,
  updateSharedNote,
  uploadSharedAttachment,
  deleteSharedAttachment,
  upsertShare,
  getShareForNote,
  getSentShares,
  deleteShare,
  getReceivedShares,
  getPublicShare,
  requestShareCode,
  verifyShareCode,
  downloadPublicAttachment,
};
