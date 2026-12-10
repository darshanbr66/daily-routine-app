/**
 * Split & Settle Phase 4, Step 4.6 — recovery cryptography (plan §8.2–8.4,
 * S3, S4, R3, R8). Pure tests, no database.
 *
 * Golden vectors (RFC 8032 test key 1), canonical bytes and hashes,
 * envelopes: tampering, wrong context (domain separation), unknown
 * version, non-canonical payloads, duplicate keys, wrong key, extra
 * fields; registry: empty pin, disjoint roles, rollback; approvals:
 * expiry, issued in the future, > 72 h, every binding.
 */
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const nodeCrypto = require("node:crypto");

const c = require("../../scripts/split-recovery/crypto");
const reg = require("../../scripts/split-recovery/registry");
const appr = require("../../scripts/split-recovery/approval");
const emptyTrust = require("../../scripts/split-recovery/trust");
const { CONTEXTS, canonicalize, domainHash, parseCanonical } = require("../../src/services/split/canonical");

const RFC_SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const RFC_PUB = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const rfcKey = c.privateKeyFromSeed(RFC_SEED, RFC_PUB);
const RFC_PUB_B64U = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";
const RFC_KEY_ID = "ed25519:21fe31dfa154a261626bf854046fd2271b7bed4b6abe45aa58877ef47f9721b9";
const SAMPLE = { type: "split-recovery-packet-submission", v: 1, packetHash: "a".repeat(64), incidentId: "INC-20261210-0123abcd", operatorId: "op:ops-1" };
const SAMPLE_CANONICAL = '{"incidentId":"INC-20261210-0123abcd","operatorId":"op:ops-1","packetHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","type":"split-recovery-packet-submission","v":1}';
const SAMPLE_HASH = "9c730073893cdf5ce4ac99408f605a3f189aa3094bf7056abbf6fc8794239bfd";
const SAMPLE_SIGNATURE = "NhiD-Vsb1yUBlk1XbwGF0m7FZ4yLz6SAb5nv94uCVdNAa7q3UX9xkdsVJ1jsAWDLLRAwhdNbxPbKXs3FgkeSAw";

const code = (fn, expected) => assert.throws(fn, (error) => error.code === expected || assert.fail(`expected ${expected}, got ${error.code}: ${error.message}`));
const tamperPayload = (env, mutate) => {
  const payload = JSON.parse(Buffer.from(env.payload, "base64url").toString("utf8"));
  mutate(payload);
  return { ...env, payload: Buffer.from(canonicalize(payload)).toString("base64url") };
};

describe("golden vectors (S4)", () => {
  test("RFC 8032 test 1: Ed25519 over the empty message", () => {
    const sig = nodeCrypto.sign(null, Buffer.alloc(0), rfcKey).toString("hex");
    assert.equal(sig, "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");
    assert.equal(c.rawPublicKey(rfcKey), RFC_PUB_B64U);
    assert.equal(c.keyIdOf(RFC_PUB_B64U), RFC_KEY_ID);
  });

  test("canonical bytes, domain hash and envelope of a sample submission", () => {
    assert.equal(canonicalize(SAMPLE), SAMPLE_CANONICAL);
    assert.equal(domainHash(CONTEXTS.recoveryPacketSubmission, SAMPLE_CANONICAL), SAMPLE_HASH);
    const env = c.signEnvelope({ context: CONTEXTS.recoveryPacketSubmission, payload: SAMPLE, privateKey: rfcKey });
    assert.deepEqual(env, {
      alg: "Ed25519",
      keyId: RFC_KEY_ID,
      context: CONTEXTS.recoveryPacketSubmission,
      payload: Buffer.from(SAMPLE_CANONICAL).toString("base64url"),
      signature: SAMPLE_SIGNATURE,
    });
    assert.deepEqual(c.verifyEnvelope(env, { context: CONTEXTS.recoveryPacketSubmission, publicKey: RFC_PUB_B64U }), SAMPLE);
  });

  test("the same payload hashed for another context gives another hash", () => {
    assert.notEqual(domainHash(CONTEXTS.recoveryApproval, SAMPLE_CANONICAL), SAMPLE_HASH);
  });
});

describe("envelopes", () => {
  const env = () => c.signEnvelope({ context: CONTEXTS.recoveryPacketSubmission, payload: SAMPLE, privateKey: rfcKey });
  const verify = (e, over = {}) => c.verifyEnvelope(e, { context: CONTEXTS.recoveryPacketSubmission, publicKey: RFC_PUB_B64U, ...over });

  test("tampered payload or signature → refused", () => {
    code(() => verify(tamperPayload(env(), (p) => (p.operatorId = "op:evil"))), "BAD_SIGNATURE");
    const e = env();
    const sig = Buffer.from(e.signature, "base64url");
    sig[0] ^= 1;
    code(() => verify({ ...e, signature: sig.toString("base64url") }), "BAD_SIGNATURE");
  });

  test("wrong context (domain separation), wrong key, extra field, other algorithm", () => {
    code(() => verify(env(), { context: CONTEXTS.recoveryApproval }), "WRONG_CONTEXT");
    // a signature made for one context does not verify in another even if the label is changed
    code(() => c.verifyEnvelope({ ...env(), context: CONTEXTS.recoveryApproval }, { context: CONTEXTS.recoveryApproval, publicKey: RFC_PUB_B64U }), "BAD_SIGNATURE");
    const other = c.generateKeyPair();
    code(() => verify(env(), { publicKey: other.publicKey }), "WRONG_KEY");
    code(() => verify({ ...env(), extra: 1 }), "BAD_ENVELOPE");
    code(() => verify({ ...env(), alg: "RSA" }), "BAD_ENVELOPE");
  });

  test("non-canonical payloads, duplicate keys and unknown versions are refused even when signed", () => {
    const signRaw = (text) => {
      const bytes = Buffer.from(text, "utf8");
      const msg = Buffer.concat([Buffer.from(CONTEXTS.recoveryPacketSubmission), Buffer.from([0]), bytes]);
      return { alg: "Ed25519", keyId: RFC_KEY_ID, context: CONTEXTS.recoveryPacketSubmission, payload: bytes.toString("base64url"), signature: nodeCrypto.sign(null, msg, rfcKey).toString("base64url") };
    };
    code(() => verify(signRaw(SAMPLE_CANONICAL.replace(",", ", "))), "NON_CANONICAL");
    code(() => verify(signRaw(`{"v":1,"v":1}`)), "NON_CANONICAL");
    code(() => verify(signRaw(SAMPLE_CANONICAL.replace('"v":1', '"v":1.0'))), "NON_CANONICAL");
    code(() => verify(signRaw(SAMPLE_CANONICAL.replace('"v":1', '"v":2'))), "UNKNOWN_VERSION");
    assert.throws(() => parseCanonical('{"b":1,"a":2}'));
    assert.throws(() => parseCanonical('{"a":1,"a":1}'));
  });

  test("base64url must be canonical; keys must be 32 bytes", () => {
    code(() => verify({ ...env(), payload: `${env().payload}=` }), "BAD_ENCODING");
    code(() => c.publicKeyFromRaw(Buffer.alloc(31).toString("base64url")), "BAD_KEY");
  });
});

/* ------------------------------------------------------------------ */

const custodian = c.generateKeyPair();
const operator = c.generateKeyPair();
const reviewer = c.generateKeyPair();
const trust = { custodianKeyId: custodian.keyId, custodianPublicKey: custodian.publicKey };
const custodianKey = c.privateKeyFromPem(custodian.privateKeyPem);
const registryPayload = (over = {}) => ({
  type: "split-recovery-registry",
  v: 1,
  registryVersion: 3,
  issuedAt: "2026-12-01T10:00:00Z",
  custodian: { id: "cust:owner", keyId: custodian.keyId },
  operators: [{ operatorId: "op:ops-1", publicKey: operator.publicKey, validFrom: "2026-01-01T00:00:00Z", validUntil: null }],
  reviewers: [
    {
      reviewerId: "rev:priya",
      publicKey: reviewer.publicKey,
      validFrom: "2026-01-01T00:00:00Z",
      validUntil: null,
      designationRef: "reviewers/priya.md@abc123",
      appAccounts: { userIds: ["0123456789abcdef01234567"], emails: ["priya@example.test"] },
      noOtherAccountsAttested: true,
    },
  ],
  ...over,
});

describe("registry (R3, S3)", () => {
  test("verifies with the pinned key; the shipped pin is empty → refused", () => {
    const env = reg.signRegistry(registryPayload(), custodianKey);
    const { registry, registryHash } = reg.verifyRegistry(env, { trust });
    assert.equal(registry.registryVersion, 3);
    assert.match(registryHash, /^[a-f0-9]{64}$/);
    assert.equal(emptyTrust.custodianPublicKey, "", "trust.js ships empty");
    code(() => reg.verifyRegistry(env, { trust: emptyTrust }), "TRUST_ANCHOR_EMPTY");
    code(() => reg.verifyRegistry(env, { trust: { custodianKeyId: operator.keyId, custodianPublicKey: custodian.publicKey } }), "TRUST_ANCHOR_INVALID");
  });

  test("signed by anyone but the custodian → refused; rollback refused", () => {
    const forged = c.signEnvelope({ context: CONTEXTS.recoveryRegistry, payload: registryPayload(), privateKey: c.privateKeyFromPem(operator.privateKeyPem) });
    code(() => reg.verifyRegistry(forged, { trust }), "WRONG_KEY");
    const env = reg.signRegistry(registryPayload(), custodianKey);
    code(() => reg.verifyRegistry(env, { trust, minVersion: 4 }), "REGISTRY_ROLLBACK");
    assert.ok(reg.verifyRegistry(env, { trust, minVersion: 3 }));
  });

  test("roles must be disjoint: no id or key twice, never the custodian's key", () => {
    const p = registryPayload();
    code(() => reg.signRegistry({ ...p, reviewers: [{ ...p.reviewers[0], publicKey: operator.publicKey }] }, custodianKey), "ROLES_NOT_DISJOINT");
    code(() => reg.signRegistry({ ...p, operators: [{ ...p.operators[0], publicKey: custodian.publicKey }] }, custodianKey), "ROLES_NOT_DISJOINT");
    code(() => reg.signRegistry({ ...p, reviewers: [{ ...p.reviewers[0], reviewerId: "rev:priya" }, { ...p.reviewers[0], publicKey: c.generateKeyPair().publicKey }] }, custodianKey), "ROLES_NOT_DISJOINT");
  });

  test("exact shape; validity windows", () => {
    code(() => reg.signRegistry({ ...registryPayload(), extra: true }, custodianKey), "BAD_PAYLOAD");
    code(() => reg.signRegistry({ ...registryPayload(), issuedAt: "2026-12-01 10:00" }, custodianKey), "BAD_PAYLOAD");
    const p = registryPayload();
    code(() => reg.signRegistry({ ...p, reviewers: [{ ...p.reviewers[0], noOtherAccountsAttested: false }] }, custodianKey), "BAD_PAYLOAD");
    const { registry } = reg.verifyRegistry(reg.signRegistry({ ...p, operators: [{ ...p.operators[0], validUntil: "2026-06-01T00:00:00Z" }] }, custodianKey), { trust });
    code(() => reg.operatorAt(registry, "op:ops-1", Date.parse("2026-12-10T00:00:00Z")), "OPERATOR_NOT_VALID");
    code(() => reg.reviewerAt(registry, "rev:nobody", Date.now()), "UNKNOWN_REVIEWER");
  });
});

describe("submissions and approvals (R8)", () => {
  const packet = {
    incidentId: "INC-20261210-0123abcd",
    groupId: "0123456789abcdef01234567",
    database: "app",
    environment: "production",
    registryVersion: 3,
    operatorId: "op:ops-1",
    steps: [
      { step: 1, action: "apply" },
      { step: 2, action: "unlock" },
    ],
    expectedPostReconciliationHash: "b".repeat(64),
  };
  const packetHash = "c".repeat(64);
  const reviewerKey = c.privateKeyFromPem(reviewer.privateKeyPem);
  const now = Date.parse("2026-12-10T12:00:00Z");
  const ctx = (over = {}) => ({ reviewerPublicKey: reviewer.publicKey, packet, packetHash, dbNowMs: now + 60_000, database: "app", environment: "production", operatorId: "op:ops-1", registryVersion: 3, ...over });
  const signed = (over = {}, opts = {}) => appr.signApproval({ ...appr.approvalPayload({ packet, packetHash, reviewerId: "rev:priya", nowMs: now, ...opts }), ...over }, reviewerKey);

  test("submission binds packet hash, incident and operator", () => {
    const sub = appr.signSubmission({ packet, packetHash, privateKey: c.privateKeyFromPem(operator.privateKeyPem) });
    assert.ok(appr.verifySubmission(sub, { operatorPublicKey: operator.publicKey, packet, packetHash }));
    code(() => appr.verifySubmission(sub, { operatorPublicKey: operator.publicKey, packet, packetHash: "d".repeat(64) }), "SUBMISSION_MISMATCH");
    code(() => appr.verifySubmission(sub, { operatorPublicKey: reviewer.publicKey, packet, packetHash }), "WRONG_KEY");
  });

  test("a valid approval verifies; expired, future, > 72 h are refused", () => {
    assert.equal(appr.verifyApproval(signed(), ctx()).decision, "approved");
    code(() => appr.verifyApproval(signed(), ctx({ dbNowMs: now + 72 * 3600 * 1000 })), "APPROVAL_EXPIRED");
    code(() => appr.verifyApproval(signed(), ctx({ dbNowMs: now - 10 * 60 * 1000 })), "APPROVAL_FROM_FUTURE");
    code(() => appr.verifyApproval(signed({ expiresAt: "2026-12-13T12:00:01Z" }), ctx()), "APPROVAL_VALIDITY");
    assert.throws(() => appr.approvalPayload({ packet, packetHash, reviewerId: "rev:priya", nowMs: now, validForMs: 73 * 3600 * 1000 }));
  });

  test("every binding: incident, group, database, environment, operator, registry, packet, steps, outcome", () => {
    const cases = [
      [{ incidentId: "INC-20261210-ffffffff" }],
      [{ groupId: "ffffffffffffffffffffffff" }],
      [{ database: "other" }],
      [{ environment: "non-production" }],
      [{ operatorId: "op:other" }],
      [{ registryVersion: 2 }],
      [{ packetHash: "d".repeat(64) }],
      [{ steps: [{ step: 1, action: "unlock" }] }],
      [{ expectedPostReconciliationHash: "e".repeat(64) }],
    ];
    for (const [over] of cases) code(() => appr.verifyApproval(signed(over), ctx()), "APPROVAL_MISMATCH");
    code(() => appr.verifyApproval(signed({ decision: "rejected" }), ctx()), "NOT_APPROVED");
    code(() => appr.verifyApproval(signed({ attestations: { notGroupMember: false, noConflictOfInterest: true } }), ctx()), "NOT_APPROVED");
    code(() => appr.verifyApproval(signed({ extra: 1 }), ctx()), "BAD_PAYLOAD");
    code(() => appr.verifyApproval(signed(), ctx({ reviewerPublicKey: operator.publicKey })), "WRONG_KEY");
  });

  test("approval ids are random", () => {
    const a = appr.approvalPayload({ packet, packetHash, reviewerId: "rev:priya", nowMs: now });
    const b = appr.approvalPayload({ packet, packetHash, reviewerId: "rev:priya", nowMs: now });
    assert.notEqual(a.approvalId, b.approvalId);
    assert.match(a.approvalId, /^[a-f0-9]{32}$/);
  });
});
