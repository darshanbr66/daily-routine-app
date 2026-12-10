const { domainHash, canonicalize, CONTEXTS } = require("../../src/services/split/canonical");
const { verifyEnvelope, signEnvelope, recoveryError, exactKeys, parseTimestamp, keyIdOf, fromB64u } = require("./crypto");

/**
 * The custodian-signed recovery registry (phase-4 plan §8.2, R3, S3).
 *
 * Verification:
 *   - the trust anchor (trust.js) is not empty, and its key id matches its key
 *   - the envelope is signed by that key, context recovery-registry/v1, v 1
 *   - exact shape; ids `op:` / `rev:`; keys are raw Ed25519 keys
 *   - no id and no key appears twice — across operators, reviewers and the
 *     custodian (roles are disjoint)
 *   - registryVersion ≥ the highest version already used by a recovery
 *     action (no rollback to an older registry)
 */
const OPERATOR_ID = /^op:[a-z0-9][a-z0-9_-]{0,62}$/;
const REVIEWER_ID = /^rev:[a-z0-9][a-z0-9_-]{0,62}$/;
const CUSTODIAN_ID = /^cust:[a-z0-9][a-z0-9_-]{0,62}$/;
const USER_ID = /^[a-f0-9]{24}$/;
const KEY_ID = /^ed25519:[a-f0-9]{64}$/;

const assertTrust = (trust) => {
  if (!trust || !trust.custodianPublicKey || !trust.custodianKeyId) {
    throw recoveryError("TRUST_ANCHOR_EMPTY", "Production recovery is disabled: no custodian key is pinned (trust.js ships empty until three independent people hold the three roles).");
  }
  if (keyIdOf(trust.custodianPublicKey) !== trust.custodianKeyId) throw recoveryError("TRUST_ANCHOR_INVALID", "The pinned custodian key id doesn't match the pinned key.");
};

const checkKey = (raw, what) => {
  if (fromB64u(raw, what).length !== 32) throw recoveryError("BAD_PAYLOAD", `${what} must be a raw 32-byte Ed25519 key.`);
  return keyIdOf(raw);
};

const checkWindow = (entry, what) => {
  const from = parseTimestamp(entry.validFrom, `${what}.validFrom`);
  const until = entry.validUntil === null ? null : parseTimestamp(entry.validUntil, `${what}.validUntil`);
  if (until !== null && until <= from) throw recoveryError("BAD_PAYLOAD", `${what}: validUntil must be after validFrom.`);
};

/** Shape and disjointness of a registry payload (no signature check). */
const checkRegistryPayload = (payload) => {
  exactKeys(payload, ["type", "v", "registryVersion", "issuedAt", "custodian", "operators", "reviewers"], "registry");
  if (payload.type !== "split-recovery-registry" || payload.v !== 1) throw recoveryError("BAD_PAYLOAD", "not a v1 recovery registry.");
  if (!Number.isSafeInteger(payload.registryVersion) || payload.registryVersion < 1) throw recoveryError("BAD_PAYLOAD", "registryVersion must be an integer ≥ 1.");
  parseTimestamp(payload.issuedAt, "issuedAt");
  exactKeys(payload.custodian, ["id", "keyId"], "custodian");
  if (!CUSTODIAN_ID.test(payload.custodian.id) || !KEY_ID.test(payload.custodian.keyId)) throw recoveryError("BAD_PAYLOAD", "custodian id or key id malformed.");
  if (!Array.isArray(payload.operators) || !Array.isArray(payload.reviewers)) throw recoveryError("BAD_PAYLOAD", "operators and reviewers must be lists.");
  const ids = new Set([payload.custodian.id]);
  const keys = new Set([payload.custodian.keyId]);
  const claim = (id, keyId, what) => {
    if (ids.has(id)) throw recoveryError("ROLES_NOT_DISJOINT", `${what}: id ${id} appears more than once.`);
    if (keys.has(keyId)) throw recoveryError("ROLES_NOT_DISJOINT", `${what}: a key appears more than once (no person or key may hold two roles).`);
    ids.add(id);
    keys.add(keyId);
  };
  payload.operators.forEach((op, i) => {
    const what = `operators[${i}]`;
    exactKeys(op, ["operatorId", "publicKey", "validFrom", "validUntil"], what);
    if (!OPERATOR_ID.test(op.operatorId)) throw recoveryError("BAD_PAYLOAD", `${what}.operatorId malformed.`);
    checkWindow(op, what);
    claim(op.operatorId, checkKey(op.publicKey, `${what}.publicKey`), what);
  });
  payload.reviewers.forEach((rev, i) => {
    const what = `reviewers[${i}]`;
    exactKeys(rev, ["reviewerId", "publicKey", "validFrom", "validUntil", "designationRef", "appAccounts", "noOtherAccountsAttested"], what);
    if (!REVIEWER_ID.test(rev.reviewerId)) throw recoveryError("BAD_PAYLOAD", `${what}.reviewerId malformed.`);
    if (typeof rev.designationRef !== "string" || rev.designationRef.length < 1 || rev.designationRef.length > 200) throw recoveryError("BAD_PAYLOAD", `${what}.designationRef required.`);
    if (rev.noOtherAccountsAttested !== true) throw recoveryError("BAD_PAYLOAD", `${what}: the reviewer must attest to having no other accounts.`);
    exactKeys(rev.appAccounts, ["userIds", "emails"], `${what}.appAccounts`);
    if (!Array.isArray(rev.appAccounts.userIds) || rev.appAccounts.userIds.some((id) => !USER_ID.test(id))) throw recoveryError("BAD_PAYLOAD", `${what}.appAccounts.userIds malformed.`);
    if (!Array.isArray(rev.appAccounts.emails) || rev.appAccounts.emails.some((e) => typeof e !== "string" || e !== e.trim().toLowerCase() || !e.includes("@"))) throw recoveryError("BAD_PAYLOAD", `${what}.appAccounts.emails must be lower-case addresses.`);
    checkWindow(rev, what);
    claim(rev.reviewerId, checkKey(rev.publicKey, `${what}.publicKey`), what);
  });
  return payload;
};

/**
 * @param envelope    the signed registry
 * @param options     { trust, minVersion } — minVersion: highest registryVersion already recorded
 * @returns {{ registry, registryHash }}
 */
const verifyRegistry = (envelope, { trust, minVersion = 0 }) => {
  assertTrust(trust);
  const payload = verifyEnvelope(envelope, { context: CONTEXTS.recoveryRegistry, publicKey: trust.custodianPublicKey, versions: [1] });
  checkRegistryPayload(payload);
  if (payload.custodian.keyId !== trust.custodianKeyId) throw recoveryError("WRONG_KEY", "The registry names a different custodian key than the pinned one.");
  if (payload.registryVersion < minVersion) throw recoveryError("REGISTRY_ROLLBACK", `registryVersion ${payload.registryVersion} is older than ${minVersion}, already used by a recovery action.`);
  return { registry: payload, registryHash: domainHash(CONTEXTS.recoveryRegistry, canonicalize(payload)) };
};

/** Custodian signs a registry payload (offline). */
const signRegistry = (payload, privateKey) => {
  checkRegistryPayload(payload);
  return signEnvelope({ context: CONTEXTS.recoveryRegistry, payload, privateKey });
};

const inWindow = (entry, nowMs) => parseTimestamp(entry.validFrom, "validFrom") <= nowMs && (entry.validUntil === null || nowMs < parseTimestamp(entry.validUntil, "validUntil"));

/** An operator valid at `nowMs`, or a refusal. */
const operatorAt = (registry, operatorId, nowMs) => {
  const op = registry.operators.find((o) => o.operatorId === operatorId);
  if (!op) throw recoveryError("UNKNOWN_OPERATOR", `${operatorId} is not in the registry.`);
  if (!inWindow(op, nowMs)) throw recoveryError("OPERATOR_NOT_VALID", `${operatorId} is not valid at this time.`);
  return op;
};

const reviewerAt = (registry, reviewerId, nowMs) => {
  const rev = registry.reviewers.find((r) => r.reviewerId === reviewerId);
  if (!rev) throw recoveryError("UNKNOWN_REVIEWER", `${reviewerId} is not in the registry.`);
  if (!inWindow(rev, nowMs)) throw recoveryError("REVIEWER_NOT_VALID", `${reviewerId} is not valid at this time.`);
  return rev;
};

module.exports = { verifyRegistry, signRegistry, checkRegistryPayload, assertTrust, operatorAt, reviewerAt, OPERATOR_ID, REVIEWER_ID };
