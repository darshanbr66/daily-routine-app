const multer = require("multer");

const MAX_FILE_SIZE_MB = 10;

const ALLOWED_MIME_TYPES = new Set([
  // Images
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/heic",
  "image/heif",

  // Documents
  "application/pdf",
  "text/plain",
  "text/csv",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_MB * 1024 * 1024,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_MIME_TYPES.has(file.mimetype)) {
      return cb(null, true);
    }

    const error = new Error(
      "Unsupported file type. Allowed: images, PDF, Word, Excel, PowerPoint, TXT, CSV."
    );
    error.status = 400;
    cb(error);
  },
});

/**
 * Single-file upload under the "file" field,
 * returning clean 400 errors instead of 500s.
 */
const uploadSingleFile = (req, res, next) => {
  upload.single("file")(req, res, (err) => {
    if (!err) {
      return next();
    }

    let message = err.message;

    if (err.code === "LIMIT_FILE_SIZE") {
      message = `File is too large. Maximum size is ${MAX_FILE_SIZE_MB}MB.`;
    }

    return res.status(err.status || 400).json({
      success: false,
      message,
    });
  });
};

module.exports = {
  uploadSingleFile,
  MAX_FILE_SIZE_MB,
};
