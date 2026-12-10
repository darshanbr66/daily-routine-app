const crypto = require("node:crypto");

const { canonicalize, parseCanonical, CONTEXTS } = require("../../src/services/split/canonical");

/**
 * Ed25519 signatures over canonical JSON (phase-4 plan §8.3, S4).
 * node:crypto only — no dependency.
 *
 *   keys       raw 32-byte Ed25519 public keys, base64url without padding;
 *              keyId = "ed25519:" + hex(SHA-256(raw key))
 *   signature  Ed25519 over UTF-8(context) ‖ 0x00 ‖ canonical payload bytes,
 *              64 bytes, base64url without padding
 *   envelope   { alg: "Ed25519", keyId, context, payload: base64url(canonical
 *              bytes), signature } — exactly these five fields
 *   verify     checks alg and context against the expected values, the key
 *              id against the given key, the signature over the EXACT
 *              payload bytes, then parses them and requires
 *              canonicalize(parse(bytes)) = bytes (refuses duplicate keys,
 *              whitespace, other number forms), and an accepted `v`.
 */
const ALG = "Ed25519";
const ENVELOPE_KEYS = ["alg", "context", "keyId", "payload", "signature"];
const B64U = /^[A-Za-z0-9_-]*$/;

const recoveryError = (code, message) => {
  const error = new Error(message);
  error.code = code;
  return error;
};

const toB64u = (buffer) => Buffer.from(buffer).toString("base64url");

/** Strict base64url (no padding, canonical): text → bytes. */
const fromB64u = (text, what = "value") => {
  if (typeof text !== "string" || !B64U.test(text)) throw recoveryError("BAD_ENCODING", `${what} is not base64url.`);
  const bytes = Buffer.from(text, "base64url");
  if (toB64u(bytes) !== text) throw recoveryError("BAD_ENCODING", `${what} is not canonical base64url.`);
  return bytes;
};

const assertContext = (context) => {
  if (!Object.values(CONTEXTS).includes(context)) throw recoveryError("BAD_CONTEXT", `unknown context ${context}.`);
};

const signingBytes = (context, payloadBytes) => Buffer.concat([Buffer.from(context, "utf8"), Buffer.from([0]), payloadBytes]);

/** Raw public key (base64url) → KeyObject. */
const publicKeyFromRaw = (raw) => {
  const bytes = fromB64u(raw, "public key");
  if (bytes.length !== 32) throw recoveryError("BAD_KEY", "an Ed25519 public key has 32 bytes.");
  return crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: raw }, format: "jwk" });
};

/** KeyObject (public or private) → raw public key, base64url. */
const rawPublicKey = (keyObject) => {
  const pub = keyObject.type === "private" ? crypto.createPublicKey(keyObject) : keyObject;
  return pub.export({ format: "jwk" }).x;
};

const keyIdOf = (raw) => `ed25519:${crypto.createHash("sha256").update(fromB64u(raw, "public key")).digest("hex")}`;

/** PEM (PKCS#8) → private KeyObject; refuses anything but Ed25519. */
const privateKeyFromPem = (pem) => {
  const key = crypto.createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw recoveryError("BAD_KEY", "an Ed25519 private key is required.");
  return key;
};

/** 32-byte seed + public key (tests, golden vectors) → private KeyObject. */
const privateKeyFromSeed = (seedHex, publicHex) =>
  crypto.createPrivateKey({
    key: { kty: "OKP", crv: "Ed25519", d: toB64u(Buffer.from(seedHex, "hex")), x: toB64u(Buffer.from(publicHex, "hex")) },
    format: "jwk",
  });

const generateKeyPair = () => {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicKey = rawPublicKey(privateKey);
  return { privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }), publicKey, keyId: keyIdOf(publicKey) };
};

/** Signs `payload` (a canonical value) for `context`. */
const signEnvelope = ({ context, payload, privateKey }) => {
  assertContext(context);
  const bytes = Buffer.from(canonicalize(payload), "utf8");
  const signature = crypto.sign(null, signingBytes(context, bytes), privateKey);
  return { alg: ALG, keyId: keyIdOf(rawPublicKey(privateKey)), context, payload: toB64u(bytes), signature: toB64u(signature) };
};

/** The payload of an envelope WITHOUT verifying it (to find which key to verify with). */
const peekPayload = (envelope) => {
  if (!envelope || typeof envelope !== "object") throw recoveryError("BAD_ENVELOPE", "not an envelope.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(fromB64u(envelope.payload, "payload"));
  return parseCanonical(text);
};

/**
 * Verifies an envelope. @returns the payload.
 * @param options { context, publicKey (raw base64url), versions: number[] }
 */
const verifyEnvelope = (envelope, { context, publicKey, versions = [1] }) => {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) throw recoveryError("BAD_ENVELOPE", "not an envelope.");
  const keys = Object.keys(envelope).sort();
  if (keys.length !== ENVELOPE_KEYS.length || keys.some((k, i) => k !== ENVELOPE_KEYS[i])) throw recoveryError("BAD_ENVELOPE", "envelope fields must be exactly alg, keyId, context, payload, signature.");
  if (envelope.alg !== ALG) throw recoveryError("BAD_ENVELOPE", "unsupported algorithm.");
  assertContext(context);
  if (envelope.context !== context) throw recoveryError("WRONG_CONTEXT", `expected context ${context}.`);
  if (envelope.keyId !== keyIdOf(publicKey)) throw recoveryError("WRONG_KEY", "the envelope was not made with the expected key.");
  const bytes = fromB64u(envelope.payload, "payload");
  const signature = fromB64u(envelope.signature, "signature");
  if (signature.length !== 64) throw recoveryError("BAD_SIGNATURE", "an Ed25519 signature has 64 bytes.");
  if (!crypto.verify(null, signingBytes(context, bytes), publicKeyFromRaw(publicKey), signature)) throw recoveryError("BAD_SIGNATURE", "the signature does not verify.");
  let payload;
  try {
    payload = parseCanonical(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    throw recoveryError("NON_CANONICAL", `payload: ${error.message}`);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw recoveryError("BAD_PAYLOAD", "payload must be an object.");
  if (!versions.includes(payload.v)) throw recoveryError("UNKNOWN_VERSION", `unsupported payload version ${payload.v}.`);
  return payload;
};

/* ------------------------------------------------------------------ */
/* strict payload shape helpers                                       */
/* ------------------------------------------------------------------ */

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** "YYYY-MM-DDTHH:MM:SSZ" → ms, refusing anything else (incl. impossible dates). */
const parseTimestamp = (text, what) => {
  if (typeof text !== "string" || !TIMESTAMP.test(text)) throw recoveryError("BAD_PAYLOAD", `${what} must be YYYY-MM-DDTHH:MM:SSZ.`);
  const ms = Date.parse(text);
  if (Number.isNaN(ms) || new Date(ms).toISOString().replace(".000Z", "Z") !== text) throw recoveryError("BAD_PAYLOAD", `${what} is not a real UTC time.`);
  return ms;
};
const formatTimestamp = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/** Refuses missing and unknown fields. */
const exactKeys = (value, keys, what) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw recoveryError("BAD_PAYLOAD", `${what} must be an object.`);
  const have = Object.keys(value).sort();
  const want = [...keys].sort();
  if (have.length !== want.length || have.some((k, i) => k !== want[i])) throw recoveryError("BAD_PAYLOAD", `${what} must have exactly: ${want.join(", ")}.`);
};

module.exports = {
  ALG,
  recoveryError,
  toB64u,
  fromB64u,
  publicKeyFromRaw,
  rawPublicKey,
  keyIdOf,
  privateKeyFromPem,
  privateKeyFromSeed,
  generateKeyPair,
  signEnvelope,
  verifyEnvelope,
  peekPayload,
  parseTimestamp,
  formatTimestamp,
  exactKeys,
};
