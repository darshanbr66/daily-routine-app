const mongoose = require("mongoose");

const { SAVINGS_ACTIONS } = require("../../models/savings/SavingsEvent");
const { MIN_YEAR, MAX_YEAR, daysInYear } = require("./challenge");

const HISTORY_DEFAULT_LIMIT = 20;
const HISTORY_MAX_LIMIT = 100;

// One crore rupees per deposit: far beyond real use, stops typing slips
const MAX_RUPEES = 10_000_000;

/** 400 with a user-safe message (sent by the global error handler). */
const badRequest = (message) => {
  const error = new Error(message);
  error.status = 400;
  return error;
};

const parseYear = (value) => {
  const year = /^\d{4}$/.test(String(value)) ? Number(value) : NaN;
  if (!(year >= MIN_YEAR && year <= MAX_YEAR)) {
    throw badRequest(`Choose a year from ${MIN_YEAR} to ${MAX_YEAR}.`);
  }
  return year;
};

const parseDay = (value, year) => {
  const day =
    typeof value === "string" && /^[1-9]\d{0,2}$/.test(value)
      ? Number(value)
      : NaN;
  if (!(day <= daysInYear(year))) {
    throw badRequest(`${year} has days 1 to ${daysInYear(year)}.`);
  }
  return day;
};

/**
 * The body is exactly { saved: true | false }. Anything else (a date,
 * amount, user or time) is refused rather than silently ignored.
 */
const parseSaved = (body) => {
  const valid =
    body &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    Object.keys(body).length === 1 &&
    typeof body.saved === "boolean";
  if (!valid) {
    throw badRequest('Send only "saved", as true or false.');
  }
  return body.saved;
};

/** Exactly { amount }, in whole rupees like the challenge itself. */
const parseAmount = (body) => {
  const valid =
    body &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    Object.keys(body).length === 1 &&
    Number.isInteger(body.amount) &&
    body.amount >= 1 &&
    body.amount <= MAX_RUPEES;
  if (!valid) {
    throw badRequest("Enter an amount in whole rupees, from 1 to 1,00,00,000.");
  }
  return body.amount;
};

/** Sent with every deposit and allocation so a retry can't repeat it. */
const parseRequestKey = (value) => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(value)) {
    throw badRequest("A valid Idempotency-Key header is required.");
  }
  return value;
};

const parseId = (value) => {
  if (!/^[0-9a-f]{24}$/.test(String(value))) {
    throw badRequest("The transaction is not valid.");
  }
  return value;
};

/** Position in the newest-first history: "<time in ms>_<record id>". */
const encodeCursor = (event) => `${event.at.getTime()}_${event._id}`;

const parseCursor = (value) => {
  const match =
    typeof value === "string" && /^(\d{1,15})_([0-9a-f]{24})$/.exec(value);
  if (!match) throw badRequest("The history position is not valid.");
  return {
    at: new Date(Number(match[1])),
    id: new mongoose.Types.ObjectId(match[2]),
  };
};

const parseLimit = (value) => {
  if (value === undefined) return HISTORY_DEFAULT_LIMIT;
  const limit =
    typeof value === "string" && /^[1-9]\d{0,2}$/.test(value)
      ? Number(value)
      : NaN;
  if (!(limit <= HISTORY_MAX_LIMIT)) {
    throw badRequest(`The limit must be from 1 to ${HISTORY_MAX_LIMIT}.`);
  }
  return limit;
};

const parseHistoryQuery = (query, year) => {
  if (query.action !== undefined && !SAVINGS_ACTIONS.includes(query.action)) {
    throw badRequest("Filter by saved or unsaved.");
  }
  return {
    limit: parseLimit(query.limit),
    action: query.action ?? null,
    day: query.day === undefined ? null : parseDay(query.day, year),
    cursor: query.cursor === undefined ? null : parseCursor(query.cursor),
  };
};

/** Extra Savings pages: the cursor is the last record's sequence number. */
const parseLedgerQuery = (query) => {
  if (
    query.cursor !== undefined &&
    !(typeof query.cursor === "string" && /^[1-9]\d{0,14}$/.test(query.cursor))
  ) {
    throw badRequest("The history position is not valid.");
  }
  return {
    limit: parseLimit(query.limit),
    before: query.cursor === undefined ? null : Number(query.cursor),
  };
};

module.exports = {
  parseYear,
  parseDay,
  parseSaved,
  parseAmount,
  parseRequestKey,
  parseId,
  parseHistoryQuery,
  parseLedgerQuery,
  encodeCursor,
};
