const { SplitError } = require("../../utils/split/SplitError");

/**
 * Module error middleware (backend architecture §7):
 * { success: false, code, message, details? }. 4xx messages are
 * user-safe; 5xx are generic and the full error is logged with [split].
 */
// eslint-disable-next-line no-unused-vars
const splitErrorHandler = (err, req, res, next) => {
  if (err instanceof SplitError) {
    if (err.status >= 500) {
      // internal invariant messages can name ledger entries or other internals (S5):
      // log them, answer with the code and a generic message only
      console.error("[split]", err.code, err.message);
      return res.status(err.status).json({ success: false, code: err.code, message: "Something went wrong. Please try again." });
    }
    return res.status(err.status).json({
      success: false,
      code: err.code,
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    });
  }

  if (err && err.name === "MulterError") {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ success: false, code: "RECEIPT_TOO_LARGE", message: "Receipts can be at most 5 MB." });
    }
    return res.status(400).json({
      success: false,
      code: "VALIDATION_ERROR",
      message: "Upload exactly one image in the field \"file\".",
      details: { fields: [{ field: "file", message: "One file only." }] },
    });
  }

  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "The request body is not valid JSON." });
  }

  if (err && err.name === "ValidationError") {
    // a Mongoose validator caught something the service didn't: still a client error
    const fields = Object.keys(err.errors || {}).map((field) => ({ field, message: "Invalid value." }));
    return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "Some values are not valid.", details: { fields } });
  }

  console.error("[split] unexpected error:", err);
  return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." });
};

module.exports = { splitErrorHandler };
