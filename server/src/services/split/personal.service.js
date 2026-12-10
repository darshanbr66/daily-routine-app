const mongoose = require("mongoose");

const SplitExpense = require("../../models/split/SplitExpense");
const { SplitError, validationError } = require("../../utils/split/SplitError");
const { runFinanceTransaction } = require("./transaction");
const engine = require("./engine");
const v = require("./validation");
const { readDate, readVersion, CATEGORIES } = require("./expenseInput");

/**
 * Personal expenses (Phase 7.4; product requirements FR-7; database design
 * §3.2 scope "personal"). Owned by one user, visible only to them, never
 * part of any group, ledger or balance (FR-7.1, financial rules #22).
 * Writes still use a transaction with the idempotency record (CC-5) and a
 * `version` for optimistic concurrency; delete is soft and restorable.
 */
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const PAGE = 20;
const KEYS = ["description", "category", "expenseDate", "notes", "currency", "amountMinor"];
const notFound = () => new SplitError(404, "NOT_FOUND", "Expense not found.");
const conflict = () => new SplitError(409, "EXPENSE_CONFLICT", "This expense changed. Reload and try again.");

const readPersonal = (body, { edit = false } = {}) => {
  v.requireBody(body, "body", edit ? [...KEYS, "version"] : KEYS, edit ? ["description", "expenseDate", "amountMinor", "version"] : ["description", "expenseDate", "amountMinor"]);
  const currency = body.currency === undefined ? "INR" : body.currency;
  const c = engine.getCurrency(currency);
  if (!c || currency !== "INR") throw new SplitError(422, "UNSUPPORTED_CURRENCY", "Only INR is available in v1.", { field: "currency" });
  if (!Number.isSafeInteger(body.amountMinor) || body.amountMinor < 1 || body.amountMinor > c.maxMinor) {
    throw new SplitError(422, "INVALID_AMOUNT", "Enter an amount greater than zero.", { field: "amountMinor" });
  }
  const category = body.category === undefined ? "other" : body.category;
  if (typeof category !== "string" || !CATEGORIES.includes(category)) throw new SplitError(422, "INVALID_CATEGORY", "Choose one of the listed categories.", { field: "category" });
  return {
    fields: {
      description: v.text(body.description, "description", { max: 120 }),
      category,
      expenseDate: readDate(body.expenseDate),
      notes: body.notes === undefined || body.notes === "" ? "" : v.text(body.notes, "notes", { max: 1000 }),
      currency,
      amountMinor: body.amountMinor,
    },
    version: edit ? readVersion(body.version) : null,
  };
};

const view = (e) => ({
  id: String(e._id),
  scope: "personal",
  description: e.description,
  category: e.category,
  expenseDate: e.expenseDate,
  notes: e.notes,
  currency: e.currency,
  amountMinor: e.amountMinor,
  status: e.status,
  version: e.version,
  createdAt: e.createdAt ? new Date(e.createdAt).toISOString() : null,
  updatedAt: e.updatedAt ? new Date(e.updatedAt).toISOString() : null,
  deletedAt: e.deletedAt ? new Date(e.deletedAt).toISOString() : null,
});

const mine = (userId, id) => ({ _id: oid(id), scope: "personal", owner: oid(userId) });

const resultFor = async (userId, id) => {
  const e = await SplitExpense.findOne(mine(userId, id)).lean();
  if (!e) throw notFound();
  return { expense: view(e) };
};

const encodeCursor = (e) => Buffer.from(`${e.expenseDate}|${e._id}`).toString("base64url");
const decodeCursor = (cursor) => {
  const text = typeof cursor === "string" && cursor.length <= 80 ? Buffer.from(cursor, "base64url").toString("utf8") : "";
  const match = /^(\d{4}-\d{2}-\d{2})\|([a-f0-9]{24})$/.exec(text);
  if (!match) throw validationError("cursor", "Invalid cursor.");
  return { $or: [{ expenseDate: { $lt: match[1] } }, { expenseDate: match[1], _id: { $lt: oid(match[2]) } }] };
};

/** GET /personal/expenses?cursor=&includeDeleted= */
const list = async (req) => {
  const filter = { scope: "personal", owner: oid(req.user.id) };
  if (req.query.includeDeleted !== "true") filter.status = "active";
  if (req.query.cursor !== undefined) filter.$and = [decodeCursor(req.query.cursor)];
  const rows = await SplitExpense.find(filter).sort({ expenseDate: -1, _id: -1 }).limit(PAGE + 1).lean();
  const page = rows.slice(0, PAGE);
  return { items: page.map(view), nextCursor: rows.length > PAGE ? encodeCursor(page[page.length - 1]) : null };
};

const getOne = (req) => resultFor(req.user.id, v.objectId(req.params.expenseId, "Expense"));

const create = async (user, body, idempotency) => {
  const input = readPersonal(body);
  await runFinanceTransaction({ idempotency }, async (session) => {
    await SplitExpense.create(
      [{ _id: idempotency.resourceId, scope: "personal", group: null, owner: user.id, createdBy: user.id, createdByMember: null, updatedBy: user.id, payers: [], shares: [], receipts: [], idempotencyKey: idempotency.rawKey, ...input.fields }],
      { session }
    );
    return { ref: { id: idempotency.resourceId, v: 1, s: 201 } };
  });
  return resultFor(user.id, idempotency.resourceId);
};

const update = async (user, id, body, idempotency) => {
  const input = readPersonal(body, { edit: true });
  await runFinanceTransaction({ idempotency }, async (session) => {
    const result = await SplitExpense.updateOne(
      { ...mine(user.id, id), status: "active", version: input.version },
      { $set: { ...input.fields, updatedBy: user.id, version: input.version + 1 } },
      { session, runValidators: true }
    );
    if (result.matchedCount !== 1) {
      if (!(await SplitExpense.exists(mine(user.id, id)).session(session))) throw notFound();
      throw conflict();
    }
    return { ref: { id: oid(id), v: input.version + 1, s: 200 } };
  });
  return resultFor(user.id, id);
};

const setDeleted = (deleted) => async (user, id, versionValue, idempotency) => {
  const version = readVersion(typeof versionValue === "string" && /^\d+$/.test(versionValue) ? Number(versionValue) : versionValue);
  await runFinanceTransaction({ idempotency }, async (session) => {
    const result = await SplitExpense.updateOne(
      { ...mine(user.id, id), status: deleted ? "active" : "deleted", version },
      { $set: deleted ? { status: "deleted", deletedAt: new Date(), deletedBy: user.id, updatedBy: user.id, version: version + 1 } : { status: "active", deletedAt: null, deletedBy: null, updatedBy: user.id, version: version + 1 } },
      { session }
    );
    if (result.matchedCount !== 1) {
      if (!(await SplitExpense.exists(mine(user.id, id)).session(session))) throw notFound();
      throw conflict();
    }
    return { ref: { id: oid(id), v: version + 1, s: 200 } };
  });
  return resultFor(user.id, id);
};

module.exports = { list, getOne, create, update, remove: setDeleted(true), restore: setDeleted(false), resultFor, view };
