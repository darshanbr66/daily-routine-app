const mongoose = require("mongoose");

const SplitExpense = require("../../models/split/SplitExpense");
const SplitReceiptQuota = require("../../models/split/SplitReceiptQuota");
const { SplitError } = require("../../utils/split/SplitError");
const { runFinanceTransaction, requireTransactions } = require("./transaction");
const { gate, lockedError } = require("./groupGate");
const lockService = require("./lock.service");
const activity = require("./activity.service");
const groups = require("./group.service");
const storage = require("./receiptStorage");
const { sanitizeReceipt } = require("./imageMetadata");
const { can } = require("./permissions");
const { involves } = require("./expenseView");
const v = require("./validation");

/**
 * Receipts (security §6, ADR-010, financial rules CC-12).
 *
 * Upload: pre-checks → detect, structural pre-filter, full decode and
 * re-encode with sharp (ADR-021; nothing else is ever stored) →
 * store sanitized bytes as `pending` → ONE transaction: idempotency record,
 * group gate (non-financial: receipts don't change money), permission and
 * expense re-check, quota counter $inc with a ceiling filter, conditional
 * $push (≤ 5), file state pending → attached, activity. On any failure,
 * or when a concurrent duplicate won the idempotency race, the pending
 * file is deleted. Receipts never change the expense version.
 */
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_RECEIPTS = 5;
const QUOTA_BYTES = 100 * 1024 * 1024;
const CLEANUP_BATCH = 20;

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const notFound = () => new SplitError(404, "NOT_FOUND", "Receipt not found.");
const limitReached = () => new SplitError(409, "RECEIPT_LIMIT_REACHED", `An expense can have at most ${MAX_RECEIPTS} receipts.`);
const quotaExceeded = () =>
  new SplitError(409, "RECEIPT_QUOTA_EXCEEDED", "You've reached your 100 MB receipt storage limit. Remove some receipts first.");

const actorAndExpense = async (session, groupId, expenseId, user) => {
  const group = await gate(groupId, session);
  const actor = groups.actorIn(group, user.id);
  const expense = await SplitExpense.findOne({ _id: expenseId, group: group._id }, null, { session }).lean();
  if (!expense) throw new SplitError(404, "NOT_FOUND", "Expense not found.");
  return { group, actor, expense };
};

/** Quota: conditional $inc inside the transaction (serializes concurrent uploads). */
const reserveQuota = async (session, userId, size) => {
  await SplitReceiptQuota.updateOne({ _id: userId }, { $setOnInsert: { bytes: 0 } }, { session, upsert: true });
  const result = await SplitReceiptQuota.updateOne(
    { _id: userId, bytes: { $lte: QUOTA_BYTES - size } },
    { $inc: { bytes: size } },
    { session }
  );
  if (result.modifiedCount !== 1) throw quotaExceeded();
};

const upload = async (user, groupId, expenseId, file, idempotency) => {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new SplitError(400, "VALIDATION_ERROR", "Attach one image in the field \"file\".", {
      fields: [{ field: "file", message: "Required." }],
    });
  }
  if (file.buffer.length > MAX_BYTES) throw new SplitError(413, "RECEIPT_TOO_LARGE", "Receipts can be at most 5 MB.");

  // cheap pre-checks first, so refused uploads never reach the decoder (all re-checked in the transaction)
  await requireTransactions(); // never decode or store a file that can't be attached
  const expense = await SplitExpense.findOne({ _id: expenseId, group: groupId }, { status: 1, receipts: 1 }).lean();
  if (!expense) throw new SplitError(404, "NOT_FOUND", "Expense not found.");
  if (expense.status !== "active") throw new SplitError(409, "EXPENSE_DELETED", "Receipts can't be added to a deleted expense.");
  if (expense.receipts.length >= MAX_RECEIPTS) throw limitReached();

  // detect → structural pre-filter → full decode + re-encode (ADR-021); only this output is stored
  const clean = await sanitizeReceipt(file.buffer, file.mimetype);
  const size = clean.buffer.length;
  const usage = await SplitReceiptQuota.findById(user.id).lean();
  if (usage && usage.bytes + size > QUOTA_BYTES) throw quotaExceeded();

  await storage.cleanup({ limit: CLEANUP_BATCH }).catch((error) => console.error("[split] receipt cleanup failed:", error.message));

  const now = new Date();
  const fileId = await storage.store(clean.buffer, {
    group: oid(groupId),
    expense: oid(expenseId),
    contentType: clean.contentType,
    size,
    sanitizer: clean.sanitizer,
    uploadedBy: oid(user.id),
    uploadedAt: now,
  });

  let outcome;
  try {
    outcome = await runFinanceTransaction({ idempotency: { ...idempotency, resourceId: fileId } }, async (session) => {
      const { group, actor, expense: current } = await actorAndExpense(session, groupId, expenseId, user);
      if (current.status !== "active") throw new SplitError(409, "EXPENSE_DELETED", "Receipts can't be added to a deleted expense.");
      if (!can.addReceipt(group, actor, current)) {
        throw new SplitError(403, "FORBIDDEN_ROLE", "Only the person who added the expense, a payer or a group admin can add receipts.");
      }
      await reserveQuota(session, oid(user.id), size);
      const pushed = await SplitExpense.updateOne(
        { _id: current._id, group: group._id, status: "active", [`receipts.${MAX_RECEIPTS - 1}`]: { $exists: false } },
        {
          $push: {
            receipts: { fileId, contentType: clean.contentType, size, uploadedByMember: actor._id, uploadedAt: now },
          },
        },
        { session }
      );
      if (pushed.modifiedCount !== 1) throw limitReached();
      if (!(await storage.setState(fileId, "pending", "attached", session))) {
        throw new SplitError(503, "TRY_AGAIN", "The upload couldn't be completed. Please try again.");
      }
      await activity.record(session, {
        group: group._id,
        actorUser: user.id,
        actorMember: actor._id,
        action: "receipt_added",
        target: { type: "expense", id: current._id, version: current.version },
        involvedMembers: [actor._id],
        sequenceAfter: group.ledgerSeq,
      });
      return { ref: { id: fileId, s: 201 } };
    });
  } catch (error) {
    await storage.remove(fileId).catch((e) => console.error("[split] pending receipt delete failed:", e.message));
    throw error;
  }
  if (outcome.replayed) {
    // a concurrent request with the same key attached its own file first
    await storage.remove(fileId).catch((e) => console.error("[split] duplicate receipt delete failed:", e.message));
  }
  return { replayed: Boolean(outcome.replayed) };
};

const removeReceipt = async (user, groupId, expenseId, fileId, idempotency) => {
  let removed = null;
  const outcome = await runFinanceTransaction({ idempotency }, async (session) => {
    const { group, actor, expense } = await actorAndExpense(session, groupId, expenseId, user);
    const receipt = expense.receipts.find((r) => String(r.fileId) === String(fileId));
    if (!receipt) throw notFound();
    if (expense.status !== "active") throw new SplitError(409, "EXPENSE_DELETED", "Receipts of a deleted expense can't be changed.");
    if (!can.removeReceipt(group, actor, expense, receipt)) {
      throw new SplitError(403, "FORBIDDEN_ROLE", "Only the uploader, the person who added the expense or a group admin can remove this receipt.");
    }
    const pulled = await SplitExpense.updateOne(
      { _id: expense._id, "receipts.fileId": receipt.fileId },
      { $pull: { receipts: { fileId: receipt.fileId } } },
      { session }
    );
    if (pulled.modifiedCount !== 1) throw notFound();
    const file = await storage.findFile(receipt.fileId, session);
    if (!file || !(await storage.setState(receipt.fileId, "attached", "removed", session))) {
      throw new SplitError(503, "TRY_AGAIN", "The receipt couldn't be removed. Please try again.");
    }
    const uploader = file.metadata && file.metadata.uploadedBy;
    if (uploader) {
      await SplitReceiptQuota.updateOne({ _id: uploader, bytes: { $gte: receipt.size } }, { $inc: { bytes: -receipt.size } }, { session });
    }
    await activity.record(session, {
      group: group._id,
      actorUser: user.id,
      actorMember: actor._id,
      action: "receipt_removed",
      target: { type: "expense", id: expense._id, version: expense.version },
      involvedMembers: [actor._id, receipt.uploadedByMember],
      sequenceAfter: group.ledgerSeq,
    });
    removed = receipt.fileId;
    return { ref: { id: expense._id } };
  });
  if (removed) await storage.remove(removed).catch((e) => console.error("[split] receipt delete failed:", e.message));
  return { replayed: Boolean(outcome && outcome.replayed) };
};

/**
 * The bytes of an attached receipt, after access checks: the receipt must
 * be listed on this expense of this group, the file must be `attached`
 * with matching group and expense, and former members must be involved.
 */
const openReceipt = async (req, expenseIdText, fileIdText) => {
  const { groupId, access: viewer } = req.split;
  const expenseId = v.objectId(expenseIdText, "Expense");
  const fileId = v.objectId(fileIdText, "Receipt");
  const expense = await SplitExpense.findOne({ _id: expenseId, group: groupId }).lean();
  if (!expense) throw notFound();
  if (viewer.level !== "active" && !involves(expense, viewer.member._id)) throw notFound();
  // R7 (strict): a receipt photo shows amounts, so none is served while the group is locked
  const lock = await lockService.readLock(groupId);
  if (lockService.isLocked({ financialLock: lock })) throw lockedError(lock);
  const receipt = expense.receipts.find((r) => String(r.fileId) === String(fileId));
  if (!receipt) throw notFound();
  const file = await storage.findFile(fileId);
  const meta = file && file.metadata;
  if (
    !meta ||
    meta.state !== "attached" ||
    String(meta.group) !== String(groupId) ||
    String(meta.expense) !== String(expenseId) ||
    meta.contentType !== receipt.contentType
  ) {
    throw notFound();
  }
  return { stream: storage.openDownload(fileId), contentType: receipt.contentType, size: file.length };
};

module.exports = { upload, removeReceipt, openReceipt, MAX_BYTES, MAX_RECEIPTS, QUOTA_BYTES };
