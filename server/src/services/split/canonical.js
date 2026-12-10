const crypto = require("node:crypto");

/**
 * Canonical JSON and domain-separated hashing (phase-4 plan §8.3, S4).
 *
 * Canonical JSON = RFC 8785 (JCS) restricted to objects, arrays, strings,
 * booleans, null and SAFE INTEGERS (no fractions, exponents or -0). Keys
 * are sorted by UTF-16 code units (JavaScript's default string order), no
 * whitespace, strings escaped exactly as JSON.stringify does.
 * Anything else (undefined, functions, Dates, BigInt, NaN, class
 * instances, unsafe numbers) is refused, so a value either has exactly one
 * byte representation or none.
 *
 * Every hash is SHA-256 over UTF-8(context) ‖ 0x00 ‖ canonical bytes, so a
 * hash made for one purpose never matches one made for another.
 *
 * Used by reconciliation reports (Step 4.3); the recovery tooling
 * (Step 4.6) uses the same functions.
 */
const CONTEXTS = Object.freeze({
  reconciliationReport: "daily-routine/split-settle/reconciliation-report/v1",
  // digests of the exact records a reconciliation examined (bound into its report)
  reconciliationInput: "daily-routine/split-settle/reconciliation-input/v1",
  // a ledger checkpoint's content (balancesHash, Step 4.4)
  ledgerCheckpoint: "daily-routine/split-settle/ledger-checkpoint/v1",
  // recovery tooling (Step 4.6, plan §8.3)
  recoveryRegistry: "daily-routine/split-settle/recovery-registry/v1",
  recoveryPacket: "daily-routine/split-settle/recovery-packet/v1",
  recoveryPacketSubmission: "daily-routine/split-settle/recovery-packet-submission/v1",
  recoveryApproval: "daily-routine/split-settle/recovery-approval/v1",
  recoveryState: "daily-routine/split-settle/recovery-state/v1",
  // deterministic ids of recovery records and entries (so outcomes can be predicted)
  recoveryId: "daily-routine/split-settle/recovery-id/v1",
});

const canonicalError = (path, message) => {
  const error = new Error(`canonical: ${path}: ${message}`);
  error.code = "NON_CANONICAL";
  return error;
};

const isPlainObject = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const write = (value, path, out) => {
  if (value === null) return out.push("null");
  switch (typeof value) {
    case "boolean":
      return out.push(value ? "true" : "false");
    case "string":
      return out.push(JSON.stringify(value));
    case "number":
      if (!Number.isSafeInteger(value)) throw canonicalError(path, "only safe integers are allowed.");
      if (Object.is(value, -0)) throw canonicalError(path, "-0 is not allowed.");
      return out.push(String(value));
    case "object":
      break;
    default:
      throw canonicalError(path, `${typeof value} is not allowed.`);
  }
  if (Array.isArray(value)) {
    out.push("[");
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, i)) throw canonicalError(`${path}[${i}]`, "sparse arrays are not allowed.");
      if (i > 0) out.push(",");
      write(value[i], `${path}[${i}]`, out);
    }
    return out.push("]");
  }
  if (!isPlainObject(value)) throw canonicalError(path, "only plain objects are allowed.");
  if (Object.getOwnPropertySymbols(value).length > 0) throw canonicalError(path, "symbol keys are not allowed.");
  const keys = Object.keys(value).sort(); // UTF-16 code unit order
  out.push("{");
  keys.forEach((key, i) => {
    if (value[key] === undefined) throw canonicalError(`${path}.${key}`, "undefined is not allowed.");
    if (i > 0) out.push(",");
    out.push(JSON.stringify(key), ":");
    write(value[key], `${path}.${key}`, out);
  });
  return out.push("}");
};

/** The canonical text of a value (throws on anything non-canonical). */
const canonicalize = (value) => {
  const out = [];
  write(value, "$", out);
  return out.join("");
};

/** SHA-256 (lowercase hex) of UTF-8(context) ‖ 0x00 ‖ UTF-8(canonical text). */
const domainHash = (context, canonicalText) => {
  if (typeof context !== "string" || !Object.values(CONTEXTS).includes(context)) throw new Error(`canonical: unknown hash context "${context}".`);
  if (typeof canonicalText !== "string") throw new Error("canonical: hash input must be canonical text.");
  return crypto.createHash("sha256").update(Buffer.from(context, "utf8")).update(Buffer.from([0])).update(Buffer.from(canonicalText, "utf8")).digest("hex");
};

/** Incremental domainHash for long sequences of canonical records (one per line). */
const createDigest = (context) => {
  if (typeof context !== "string" || !Object.values(CONTEXTS).includes(context)) throw new Error(`canonical: unknown hash context "${context}".`);
  const hash = crypto.createHash("sha256").update(Buffer.from(context, "utf8")).update(Buffer.from([0]));
  let count = 0;
  return {
    add(value) {
      hash.update(Buffer.from(`${canonicalize(value)}
`, "utf8"));
      count += 1;
    },
    digest: () => ({ count, hash: hash.digest("hex") }),
  };
};

/**
 * Parses text that must already be canonical: JSON.parse, then the text
 * must equal canonicalize(result). This refuses whitespace, key order,
 * escapes, number forms, duplicate keys (JSON.parse keeps one, so the
 * re-serialized text differs) and anything outside the canonical subset.
 */
const parseCanonical = (text) => {
  if (typeof text !== "string") throw canonicalError("$", "input must be text.");
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw canonicalError("$", "not JSON.");
  }
  if (canonicalize(value) !== text) throw canonicalError("$", "not canonical (or duplicate keys).");
  return value;
};

/** canonicalize + domainHash in one step. */
const hashValue = (context, value) => {
  const text = canonicalize(value);
  return { text, hash: domainHash(context, text) };
};

module.exports = { canonicalize, parseCanonical, domainHash, hashValue, createDigest, CONTEXTS };
