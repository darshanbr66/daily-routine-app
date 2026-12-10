const { asyncHandler } = require("../../utils/split/asyncHandler");
const { objectId } = require("../../services/split/validation");
const expenseService = require("../../services/split/expense.service");
const receiptService = require("../../services/split/receipt.service");
const previewService = require("../../services/split/preview.service");

/**
 * Expense, receipt and preview controllers (request ↔ response only).
 * Rules and authorization live in the services.
 */
const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });

const written = (res, outcome, status = 200) => {
  if (outcome.replayed) res.set("Idempotent-Replayed", "true");
  const { replayed, ...data } = outcome;
  return ok(res, data, replayed ? 200 : status);
};

const preview = asyncHandler(async (req, res) => {
  ok(res, await previewService.preview(req.user, req.body));
});

const listExpenses = asyncHandler(async (req, res) => {
  ok(res, await expenseService.listExpenses(req));
});

const getExpense = asyncHandler(async (req, res) => {
  ok(res, await expenseService.getExpense(req, req.params.expenseId));
});

const listRevisions = asyncHandler(async (req, res) => {
  ok(res, await expenseService.listRevisions(req, req.params.expenseId));
});

const createExpense = asyncHandler(async (req, res) => {
  written(res, await expenseService.createExpense(req.user, req.split.groupId, req.body, req.split.idempotency), 201);
});

const updateExpense = asyncHandler(async (req, res) => {
  const expenseId = objectId(req.params.expenseId, "Expense");
  written(res, await expenseService.updateExpense(req.user, req.split.groupId, expenseId, req.body, req.split.idempotency));
});

const deleteExpense = asyncHandler(async (req, res) => {
  const expenseId = objectId(req.params.expenseId, "Expense");
  written(res, await expenseService.deleteExpense(req.user, req.split.groupId, expenseId, req.query.version, req.split.idempotency));
});

const restoreExpense = asyncHandler(async (req, res) => {
  const expenseId = objectId(req.params.expenseId, "Expense");
  written(res, await expenseService.restoreExpense(req.user, req.split.groupId, expenseId, req.body, req.split.idempotency));
});

const expenseOnly = async (req) =>
  (await expenseService.resultFor(req.user, req.split.groupId, objectId(req.params.expenseId, "Expense"))).expense;

const uploadReceipt = asyncHandler(async (req, res) => {
  const expenseId = objectId(req.params.expenseId, "Expense");
  const outcome = await receiptService.upload(req.user, req.split.groupId, expenseId, req.file, req.split.idempotency);
  if (outcome.replayed) res.set("Idempotent-Replayed", "true");
  ok(res, { expense: await expenseOnly(req) }, outcome.replayed ? 200 : 201);
});

const removeReceipt = asyncHandler(async (req, res) => {
  const expenseId = objectId(req.params.expenseId, "Expense");
  const fileId = objectId(req.params.fileId, "Receipt");
  const outcome = await receiptService.removeReceipt(req.user, req.split.groupId, expenseId, fileId, req.split.idempotency);
  if (outcome.replayed) res.set("Idempotent-Replayed", "true");
  ok(res, { expense: await expenseOnly(req) });
});

const downloadReceipt = asyncHandler(async (req, res) => {
  const { stream, contentType, size } = await receiptService.openReceipt(req, req.params.expenseId, req.params.fileId);
  res.set({
    "Content-Type": contentType,
    "Content-Length": String(size),
    "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  });
  stream.once("error", (error) => {
    console.error("[split] receipt stream failed:", error.message);
    if (!res.headersSent) res.status(500).end();
    else res.destroy(error);
  });
  stream.pipe(res);
});

const flagExpense = asyncHandler(async (req, res) => {
  written(res, await expenseService.flagExpense(req.user, req.split.groupId, req.params.expenseId, req.body));
});
const resolveFlag = asyncHandler(async (req, res) => {
  written(res, await expenseService.resolveFlag(req.user, req.split.groupId, req.params.expenseId, req.body));
});

module.exports = {
  flagExpense,
  resolveFlag,
  preview,
  listExpenses,
  getExpense,
  listRevisions,
  createExpense,
  updateExpense,
  deleteExpense,
  restoreExpense,
  uploadReceipt,
  removeReceipt,
  downloadReceipt,
  expenseOnly,
};
