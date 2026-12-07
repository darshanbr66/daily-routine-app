/**
 * Input validation helpers shared by the engine.
 *
 * The engine validates everything it is given and rejects anything
 * invalid or inconsistent. It never trims, rounds, clamps or otherwise
 * "fixes" a value.
 */
const {
  validationError,
  financialError,
  invariantError,
} = require("../../../utils/split/SplitError");

const LIMITS = Object.freeze({
  /** Members per group (database design: ≤ 50), so also per split. */
  MAX_PARTICIPANTS: 50,
  /** Payers per expense (financial rules §4). */
  MAX_PAYERS: 10,
  /** Items per itemized expense (API spec §3.4). */
  MAX_ITEMS: 100,
  /** Consumers per item: everyone in the group at most. */
  MAX_CONSUMERS_PER_ITEM: 50,
  /** Share units: 1 share = 100 units; 0.01–1000 shares (financial rules SH-3). */
  SHARE_UNITS_PER_SHARE: 100,
  MIN_SHARE_UNITS: 1,
  MAX_SHARE_UNITS: 100_000,
  /** Basis points: 100% = 10 000 (financial rules §3.3). */
  BPS_TOTAL: 10_000,
  /** Item labels are display text only; they never affect amounts. */
  MAX_ITEM_LABEL_LENGTH: 100,
});

/**
 * Member ids are opaque strings (MongoDB ObjectId hex in production,
 * short ids such as "A" in tests and examples).
 */
const MEMBER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const isPlainObject = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const requireObject = (value, field) => {
  if (!isPlainObject(value)) throw validationError(field, `${field} must be an object.`);
  return value;
};

/**
 * Rejects unknown keys (so a typo such as "shareUnit" fails loudly instead
 * of being ignored) and missing required keys.
 */
const requireKeys = (object, field, allowed, required = allowed) => {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) {
      throw validationError(`${field}.${key}`, `Unknown field "${key}" in ${field}.`);
    }
  }
  for (const key of required) {
    if (object[key] === undefined) {
      throw validationError(`${field}.${key}`, `${field}.${key} is required.`);
    }
  }
  return object;
};

const requireArray = (value, field, { min = 0, max = Infinity } = {}) => {
  if (!Array.isArray(value)) throw validationError(field, `${field} must be a list.`);
  if (value.length < min) {
    throw validationError(field, `${field} needs at least ${min} ${min === 1 ? "entry" : "entries"}.`);
  }
  if (value.length > max) {
    throw validationError(field, `${field} can have at most ${max} entries.`);
  }
  return value;
};

const requireMemberId = (value, field) => {
  if (typeof value !== "string" || !MEMBER_ID_PATTERN.test(value)) {
    throw validationError(field, `${field} must be a member id (1–64 letters, digits, "_" or "-").`);
  }
  return value;
};

const requireUniqueMembers = (memberIds, field) => {
  const seen = new Set();
  for (const memberId of memberIds) {
    if (seen.has(memberId)) {
      throw financialError("DUPLICATE_MEMBER", `The same person appears more than once in ${field}.`, {
        field,
        memberId,
      });
    }
    seen.add(memberId);
  }
};

/** An amount in minor units that must be 1 … currency.maxMinor (R-5). */
const requireAmountMinor = (value, currency, field) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > currency.maxMinor) {
    const message =
      value === 0
        ? `${field} can't be 0.`
        : `${field} must be a whole number of minor units between 1 and ${currency.maxMinor}.`;
    throw financialError("INVALID_AMOUNT", message, {
      field,
      minMinor: 1,
      maxMinor: currency.maxMinor,
    });
  }
  return value;
};

/** An amount in minor units that may be 0 (tax, tip, discount …). */
const requireNonNegativeMinor = (value, currency, field) => {
  if (!Number.isSafeInteger(value) || value < 0 || value > currency.maxMinor) {
    throw financialError(
      "INVALID_AMOUNT",
      `${field} must be a whole number of minor units between 0 and ${currency.maxMinor}.`,
      { field, minMinor: 0, maxMinor: currency.maxMinor }
    );
  }
  return value;
};

/** Exact sum of integers using BigInt (no precision loss at any size). */
const sumBig = (values) => values.reduce((total, value) => total + BigInt(value), 0n);

/** Converts a BigInt back to Number only when it is a safe integer (R-6). */
const toSafeNumber = (value, what) => {
  if (value > MAX_SAFE || value < -MAX_SAFE) {
    throw invariantError(`${what} is outside the safe integer range.`);
  }
  return Number(value);
};

/**
 * Deterministic member-id order: plain code-unit comparison, which equals
 * ObjectId hex order for lowercase hex ids. Never locale-dependent.
 */
const compareMemberIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

module.exports = {
  LIMITS,
  MEMBER_ID_PATTERN,
  isPlainObject,
  requireObject,
  requireKeys,
  requireArray,
  requireMemberId,
  requireUniqueMembers,
  requireAmountMinor,
  requireNonNegativeMinor,
  sumBig,
  toSafeNumber,
  compareMemberIds,
};
