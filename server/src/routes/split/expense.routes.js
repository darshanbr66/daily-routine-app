const crypto = require("node:crypto");
const express = require("express");
const multer = require("multer");
const mongoose = require("mongoose");

const { authenticate } = require("../../middleware/auth.middleware");
const { loadGroupAccess, requireActiveMember, requireIdempotency } = require("../../middleware/split/groupAccess");
const { financialWriteLimiter, previewLimiter, receiptLimiter } = require("../../middleware/split/rateLimits");
const { RESOURCE_TYPES } = require("../../models/split/SplitIdempotencyKey");
const { objectId } = require("../../services/split/validation");
const { fingerprintBody } = require("../../services/split/expenseInput");
const expenseService = require("../../services/split/expense.service");
const c = require("../../controllers/split/expense.controller");
const { SplitError } = require("../../utils/split/SplitError");
const { areReceiptUploadsEnabled } = require("../../utils/split/flags");

/** Refuses uploads before the file is read when they are switched off. */
const requireReceiptUploads = (req, res, next) =>
  areReceiptUploadsEnabled()
    ? next()
    : next(new SplitError(403, "RECEIPT_UPLOADS_DISABLED", "Receipt uploads aren't available yet."));

/**
 * Phase 3 routes: expenses, receipts and the split preview. Every money
 * change and every receipt upload/removal requires an Idempotency-Key
 * (financial rules CC-5, CC-11, CC-12). The key check runs before the
 * active-member check so a retry after success replays.
 */
const router = express.Router();

const receiptUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0, parts: 2 },
}).single("file");

const expenseIdParam = (req) => objectId(req.params.expenseId, "Expense");

const expenseReplay = (req, record) => expenseService.resultFor(req.user, req.split.groupId, record.r.id);

const expenseOnlyReplay = async (req) => ({ expense: await c.expenseOnly(req) });

const createKey = requireIdempotency(RESOURCE_TYPES.expense, {
  resourceId: () => new mongoose.Types.ObjectId(),
  fingerprintBody: (req) => fingerprintBody(req.body),
  replay: expenseReplay,
});
const editKey = requireIdempotency(RESOURCE_TYPES.expense, {
  resourceId: expenseIdParam,
  fingerprintBody: (req) => fingerprintBody(req.body),
  replay: expenseReplay,
});
const deleteKey = requireIdempotency(RESOURCE_TYPES.expense, {
  resourceId: expenseIdParam,
  fingerprintBody: (req) => ({ version: req.query.version === undefined ? null : String(req.query.version) }),
  replay: expenseReplay,
});
const restoreKey = requireIdempotency(RESOURCE_TYPES.expense, { resourceId: expenseIdParam, replay: expenseReplay });
const uploadKey = requireIdempotency(RESOURCE_TYPES.receipt, {
  resourceId: expenseIdParam,
  fingerprintBody: (req) => ({
    sha256: req.file && Buffer.isBuffer(req.file.buffer) ? crypto.createHash("sha256").update(req.file.buffer).digest("hex") : null,
    type: req.file ? String(req.file.mimetype) : null,
  }),
  replay: expenseOnlyReplay,
});
const removeKey = requireIdempotency(RESOURCE_TYPES.receipt, { resourceId: expenseIdParam, replay: expenseOnlyReplay });

const read = [authenticate, loadGroupAccess];
const money = [authenticate, financialWriteLimiter, loadGroupAccess];

router.post("/preview", authenticate, previewLimiter, c.preview);

const base = "/groups/:groupId/expenses";
router.get(base, ...read, c.listExpenses);
router.post(base, ...money, createKey, requireActiveMember, c.createExpense);
router.get(`${base}/:expenseId`, ...read, c.getExpense);
router.get(`${base}/:expenseId/revisions`, ...read, c.listRevisions);
router.put(`${base}/:expenseId`, ...money, editKey, requireActiveMember, c.updateExpense);
router.delete(`${base}/:expenseId`, ...money, deleteKey, requireActiveMember, c.deleteExpense);
router.post(`${base}/:expenseId/restore`, ...money, restoreKey, requireActiveMember, c.restoreExpense);

// Phase 5: dispute flags (no financial effect; allowed while locked, FL-2)
router.post(`${base}/:expenseId/flag`, ...money, requireActiveMember, c.flagExpense);
router.post(`${base}/:expenseId/resolve-flag`, ...money, requireActiveMember, c.resolveFlag);

router.post(
  `${base}/:expenseId/receipts`,
  authenticate,
  requireReceiptUploads,
  receiptLimiter,
  loadGroupAccess,
  receiptUpload,
  uploadKey,
  requireActiveMember,
  c.uploadReceipt
);
router.get(`${base}/:expenseId/receipts/:fileId`, ...read, c.downloadReceipt);
router.delete(`${base}/:expenseId/receipts/:fileId`, ...money, removeKey, requireActiveMember, c.removeReceipt);

module.exports = router;
