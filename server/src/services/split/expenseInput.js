const { SplitError, validationError, financialError } = require("../../utils/split/SplitError");
const { CATEGORIES } = require("../../models/split/SplitExpense");
const engine = require("./engine");
const v = require("./validation");

/**
 * Request → validated expense input (API §3.4, financial rules §8).
 *
 * Descriptive fields are checked here; every money field goes through the
 * Phase 1 engine (`computeExpense`), which is the only place shares,
 * payers and nets are calculated. Client shares are optional and only
 * compared (ADR-011 revised).
 */
const CREATE_KEYS = [
  "description",
  "category",
  "expenseDate",
  "notes",
  "currency",
  "amountMinor",
  "payers",
  "payersEqually",
  "splitMethod",
  "splitInput",
  "clientShares",
  "confirmDuplicate",
];
const EDIT_KEYS = [...CREATE_KEYS.filter((key) => key !== "confirmDuplicate"), "version", "reason"];
const REQUIRED = ["description", "expenseDate", "currency", "amountMinor", "splitMethod", "splitInput"];

/**
 * Payers are either explicit amounts (`payers`) or "split equally between
 * these payers" (`payersEqually: [memberId]`), which the SERVER turns into
 * amounts with the engine — the client never sends preview results back
 * (ADR-011 revised). Exactly one of the two.
 */
const readPayers = (body) => {
  const hasPayers = body.payers !== undefined;
  const hasEqual = body.payersEqually !== undefined;
  if (hasPayers === hasEqual) throw validationError("payers", "Send either payers (amounts) or payersEqually (member ids).");
  if (hasPayers) return body.payers;
  return engine.splitPaymentEqually(body.amountMinor, body.payersEqually, body.currency).payers;
};

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** "YYYY-MM-DD", a real calendar date, 2000-01-01 … today + 1 day (UTC). */
const readDate = (value, now = new Date()) => {
  const match = typeof value === "string" ? DATE_PATTERN.exec(value) : null;
  const fail = () => financialError("INVALID_DATE", "Enter a valid date (not in the future).", { field: "expenseDate" });
  if (!match) throw fail();
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const time = Date.UTC(year, month - 1, day);
  const back = new Date(time);
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) throw fail();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (time < Date.UTC(2000, 0, 1) || time > today + DAY_MS) throw fail();
  return value;
};

const readVersion = (value, field = "version") => {
  if (!Number.isSafeInteger(value) || value < 1) throw validationError(field, `${field} must be the expense's current version.`);
  return value;
};

/** Normalized description for the probable-duplicate check (financial rules §11.3). */
const normalizeDescription = (text) => text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Validates an expense body and computes it with the engine.
 * @returns {{ fields, computed, clientShares, confirmDuplicate, version?, reason? }}
 */
const readExpense = (body, { edit = false } = {}) => {
  v.requireBody(body, "body", edit ? EDIT_KEYS : CREATE_KEYS, edit ? [...REQUIRED, "version"] : REQUIRED);

  const description = v.text(body.description, "description", { max: 120 });
  const category = body.category === undefined ? "other" : body.category;
  if (typeof category !== "string" || !CATEGORIES.includes(category)) {
    throw new SplitError(422, "INVALID_CATEGORY", "Choose one of the listed categories.", { field: "category", categories: CATEGORIES });
  }
  const notes = body.notes === undefined || body.notes === "" ? "" : v.text(body.notes, "notes", { max: 1000 });
  const expenseDate = readDate(body.expenseDate);
  if (body.confirmDuplicate !== undefined) v.bool(body.confirmDuplicate, "confirmDuplicate");

  const computed = engine.computeExpense({
    amountMinor: body.amountMinor,
    currency: body.currency,
    payers: readPayers(body),
    splitMethod: body.splitMethod,
    splitInput: body.splitInput,
  });
  if (body.clientShares !== undefined) engine.assertClientSharesMatch(computed.shares, body.clientShares);

  const out = {
    fields: { description, category, expenseDate, notes },
    computed,
    splitInput: body.splitInput,
    confirmDuplicate: body.confirmDuplicate === true,
  };
  if (edit) {
    out.version = readVersion(body.version);
    out.reason = body.reason === undefined || body.reason === "" ? null : v.text(body.reason, "reason", { max: 200 });
  }
  return out;
};

/** Fields that are not part of the operation's identity (financial rules CC-11). */
const fingerprintBody = (body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const rest = { ...body };
  delete rest.confirmDuplicate;
  delete rest.clientShares;
  return rest;
};

module.exports = { readPayers, readExpense, readDate, readVersion, normalizeDescription, fingerprintBody, CATEGORIES };
