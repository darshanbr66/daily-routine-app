const { verifyAccessToken } = require("../utils/jwt");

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
} = require("../services/share.service");

const sendError = (res, error, fallback = 500) => {
  if (!error.status || error.status >= 500) {
    console.error(error);
  }

  const body = {
    success: false,
    message: error.message || "Something went wrong.",
  };

  if (error.requiresVerification) {
    body.requiresVerification = true;
    body.ownerName = error.ownerName;
  }

  return res.status(error.status || fallback).json(body);
};

/**
 * Public routes: identify a logged-in user if a valid token is sent,
 * otherwise continue anonymously. Never returns 401.
 */
const getViewer = (req) => {
  const viewer = {
    viewerToken: req.headers["x-share-viewer"] || null,
  };

  const authHeader = req.headers.authorization;

  if (authHeader?.startsWith("Bearer ")) {
    try {
      const decoded = verifyAccessToken(authHeader.split(" ")[1]);

      if (decoded?.id) {
        viewer.user = { id: decoded.id, email: decoded.email };
      }
    } catch {
      // expired/invalid -> anonymous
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
      getViewer(req)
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
      getViewer(req),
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
    await assertCanEdit(req.params.token, getViewer(req), {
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
      getViewer(req),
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
      getViewer(req),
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
      getViewer(req),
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

module.exports = {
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
