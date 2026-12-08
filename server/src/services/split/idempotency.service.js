const crypto = require("node:crypto");

const SplitIdempotencyKey = require("../../models/split/SplitIdempotencyKey");
const { SplitError, validationError } = require("../../utils/split/SplitError");

/**
 * Permanent idempotency records (financial rules CC-5, CC-6, CC-9;
 * database design §3.7). The record is inserted inside the same
 * transaction as the write; a retry with the same key replays the
 * original result, a different request with the same key is refused.
 */
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
const HASH_BYTES = 16;

const hash128 = (text) => crypto.createHash("sha256").update(text).digest().subarray(0, HASH_BYTES);

/** JSON with object keys sorted, so key order never changes a fingerprint. */
const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
};

/** Reads and validates the Idempotency-Key header (400 IDEMPOTENCY_KEY_REQUIRED). */
const readKey = (req) => {
  const key = req.get("Idempotency-Key");
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) {
    throw new SplitError(
      400,
      "IDEMPOTENCY_KEY_REQUIRED",
      "This change needs an Idempotency-Key header (8–100 letters, digits, \"-\" or \"_\").",
      { fields: [{ field: "Idempotency-Key", message: "Required, 8–100 characters [A-Za-z0-9_-]." }] }
    );
  }
  return key;
};

/**
 * Request fingerprint: method + path (with ids) + canonical body. Callers
 * may pass the body to fingerprint, e.g. without `confirmDuplicate`
 * (financial rules CC-11) or with the hash of an uploaded file (CC-12).
 */
const fingerprintOf = (req, body = req.body) => `${req.method} ${req.baseUrl}${req.path} ${canonicalJson(body || {})}`;

/** Everything the transaction helper needs to store or check a key. */
const describe = (req, resourceType, resourceId, fingerprintBody) => {
  const key = readKey(req);
  if (!req.user || !req.user.id) throw validationError("user", "Authentication required.");
  return {
    id: hash128(`${req.user.id}:${key}`),
    f: hash128(fingerprintOf(req, fingerprintBody === undefined ? req.body : fingerprintBody)),
    resourceType,
    resourceId,
    rawKey: key,
  };
};

const insert = async (key, session) => {
  await SplitIdempotencyKey.create(
    [{ _id: key.id, f: key.f, r: { t: key.resourceType, id: key.resourceId, v: 0, s: 0 } }],
    { session }
  );
};

const setResult = async (key, ref, session) => {
  await SplitIdempotencyKey.updateOne(
    { _id: key.id },
    { $set: { r: { t: key.resourceType, id: ref.id, v: ref.v || 0, s: ref.s || 200 } } },
    { session }
  );
};

const find = (key) => SplitIdempotencyKey.findById(key.id).lean();

const assertSameRequest = (record, key) => {
  if (!Buffer.from(record.f.buffer || record.f).equals(Buffer.from(key.f))) {
    throw new SplitError(
      422,
      "IDEMPOTENCY_KEY_REUSED",
      "This Idempotency-Key was already used for a different request. Use a new key for a new change."
    );
  }
  return record;
};

const isDuplicateKeyError = (error) =>
  Boolean(error) && error.code === 11000 && String(error.message).includes("split_idempotency_keys");

module.exports = {
  KEY_PATTERN,
  canonicalJson,
  hash128,
  readKey,
  describe,
  insert,
  setResult,
  find,
  assertSameRequest,
  isDuplicateKeyError,
};
