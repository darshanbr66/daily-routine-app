const mongoose = require("mongoose");

const { SplitError, validationError } = require("../../utils/split/SplitError");
const { requireObject, requireKeys } = require("./engine/validate");

/**
 * Small hand-written validators for group/member input (ADR-007, backend
 * architecture §8). Bodies are whitelisted: unknown fields are rejected,
 * so mass assignment of role, status, balances, sequences or the lock is
 * impossible.
 */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const GROUP_COLORS = Object.freeze(["indigo", "teal", "emerald", "amber", "rose", "sky", "violet", "slate"]);
const CREATABLE_TYPES = Object.freeze(["home", "trip", "couple", "work", "other"]);

const requireBody = (body, field, allowed, required = []) => {
  requireObject(body === undefined ? {} : body, field);
  requireKeys(body || {}, field, allowed, required);
  return body || {};
};

const text = (value, field, { min = 1, max, optional = false } = {}) => {
  if (value === undefined || value === null) {
    if (optional) return undefined;
    throw validationError(field, `${field} is required.`);
  }
  if (typeof value !== "string") throw validationError(field, `${field} must be text.`);
  const cleaned = value.replace(CONTROL_CHARS, "").trim();
  if (cleaned.length < min || cleaned.length > max) {
    throw validationError(field, `${field} must be ${min}–${max} characters.`);
  }
  return cleaned;
};

const email = (value, field) => {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw validationError(field, `${field} must be an email address.`);
  const cleaned = value.trim().toLowerCase();
  if (cleaned.length > 254 || !EMAIL_PATTERN.test(cleaned)) {
    throw validationError(field, `${field} must be a valid email address.`);
  }
  return cleaned;
};

const bool = (value, field) => {
  if (typeof value !== "boolean") throw validationError(field, `${field} must be true or false.`);
  return value;
};

const oneOf = (value, field, options) => {
  if (typeof value !== "string" || !options.includes(value)) {
    throw validationError(field, `${field} must be one of: ${options.join(", ")}.`);
  }
  return value;
};

/** A path or body id. Invalid ids are 404, never a cast error. */
const objectId = (value, what = "Resource") => {
  if (typeof value !== "string" || !mongoose.isValidObjectId(value) || !/^[a-f0-9]{24}$/i.test(value)) {
    throw new SplitError(404, "NOT_FOUND", `${what} not found.`);
  }
  return new mongoose.Types.ObjectId(value);
};

/** A user id in a request body: malformed is a 400, not a 404. */
const bodyObjectId = (value, field) => {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    throw validationError(field, `${field} must be an id.`);
  }
  return new mongoose.Types.ObjectId(value);
};

const icon = (value, field) => {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw validationError(field, `${field} must be text.`);
  const cleaned = value.replace(CONTROL_CHARS, "").trim();
  if (cleaned.length > 16) throw validationError(field, `${field} must be at most 16 characters.`);
  return cleaned;
};

module.exports = {
  GROUP_COLORS,
  CREATABLE_TYPES,
  requireBody,
  text,
  email,
  bool,
  oneOf,
  objectId,
  bodyObjectId,
  icon,
};
