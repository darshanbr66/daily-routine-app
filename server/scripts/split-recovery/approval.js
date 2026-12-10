const crypto = require("node:crypto");

const { CONTEXTS, canonicalize } = require("../../src/services/split/canonical");
const { signEnvelope, verifyEnvelope, recoveryError, exactKeys, parseTimestamp, formatTimestamp } = require("./crypto");

/**
 * Operator submissions and reviewer approvals (phase-4 plan §8.4 steps
 * 2–4, R8, S3, S4).
 *
 * Submission (operator key, context recovery-packet-submission/v1):
 *   { type, v: 1, packetHash, incidentId, operatorId }
 * Approval (reviewer key, context recovery-approval/v1): bound to incident,
 *   group, database, environment, operator, registry version, packet hash,
 *   the steps, the expected post-reconciliation hash; random approvalId;
 *   expiresAt − issuedAt ≤ 72 h; both attestations true.
 */
const MAX_VALIDITY_MS = 72 * 60 * 60 * 1000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;
const HASH = /^[a-f0-9]{64}$/;
const APPROVAL_FIELDS = [
  "type",
  "v",
  "approvalId",
  "incidentId",
  "groupId",
  "database",
  "environment",
  "registryVersion",
  "packetHash",
  "operatorId",
  "steps",
  "expectedPostReconciliationHash",
  "decision",
  "reviewerId",
  "issuedAt",
  "expiresAt",
  "attestations",
  "comments",
];

const stepsOf = (packet) => packet.steps.map((s) => ({ step: s.step, action: s.action }));

const signSubmission = ({ packet, packetHash, privateKey }) =>
  signEnvelope({
    context: CONTEXTS.recoveryPacketSubmission,
    payload: { type: "split-recovery-packet-submission", v: 1, packetHash, incidentId: packet.incidentId, operatorId: packet.operatorId },
    privateKey,
  });

const verifySubmission = (envelope, { operatorPublicKey, packet, packetHash }) => {
  const payload = verifyEnvelope(envelope, { context: CONTEXTS.recoveryPacketSubmission, publicKey: operatorPublicKey, versions: [1] });
  exactKeys(payload, ["type", "v", "packetHash", "incidentId", "operatorId"], "submission");
  if (payload.type !== "split-recovery-packet-submission") throw recoveryError("BAD_PAYLOAD", "not a packet submission.");
  if (payload.packetHash !== packetHash || payload.incidentId !== packet.incidentId || payload.operatorId !== packet.operatorId) {
    throw recoveryError("SUBMISSION_MISMATCH", "The operator's submission is for another packet, incident or operator.");
  }
  return payload;
};

/**
 * The reviewer's approval payload for a packet. `nowMs` comes from the
 * reviewer's machine (offline); execution checks it against the DATABASE clock.
 */
const approvalPayload = ({ packet, packetHash, reviewerId, nowMs, validForMs = MAX_VALIDITY_MS, comments = "" }) => {
  if (!(validForMs > 0 && validForMs <= MAX_VALIDITY_MS)) throw recoveryError("BAD_REQUEST", "an approval is valid for at most 72 hours.");
  return {
    type: "split-recovery-approval",
    v: 1,
    approvalId: crypto.randomBytes(16).toString("hex"),
    incidentId: packet.incidentId,
    groupId: packet.groupId,
    database: packet.database,
    environment: packet.environment,
    registryVersion: packet.registryVersion,
    packetHash,
    operatorId: packet.operatorId,
    steps: stepsOf(packet),
    expectedPostReconciliationHash: packet.expectedPostReconciliationHash,
    decision: "approved",
    reviewerId,
    issuedAt: formatTimestamp(nowMs),
    expiresAt: formatTimestamp(nowMs + validForMs),
    attestations: { notGroupMember: true, noConflictOfInterest: true },
    comments: String(comments).slice(0, 1000),
  };
};

const signApproval = (payload, privateKey) => signEnvelope({ context: CONTEXTS.recoveryApproval, payload, privateKey });

/**
 * Checks b–e of execution (§8.4 step 4): signature, validity, binding.
 * @param ctx { reviewerPublicKey, packet, packetHash, dbNowMs, database, environment, operatorId, registryVersion }
 */
const verifyApproval = (envelope, ctx) => {
  const payload = verifyEnvelope(envelope, { context: CONTEXTS.recoveryApproval, publicKey: ctx.reviewerPublicKey, versions: [1] });
  exactKeys(payload, APPROVAL_FIELDS, "approval");
  if (payload.type !== "split-recovery-approval") throw recoveryError("BAD_PAYLOAD", "not an approval.");
  if (!/^[a-f0-9]{32}$/.test(payload.approvalId)) throw recoveryError("BAD_PAYLOAD", "approvalId malformed.");
  if (payload.decision !== "approved") throw recoveryError("NOT_APPROVED", "The reviewer did not approve.");
  exactKeys(payload.attestations, ["notGroupMember", "noConflictOfInterest"], "attestations");
  if (payload.attestations.notGroupMember !== true || payload.attestations.noConflictOfInterest !== true) throw recoveryError("NOT_APPROVED", "The reviewer's attestations are missing.");
  if (typeof payload.comments !== "string") throw recoveryError("BAD_PAYLOAD", "comments must be text.");
  const issued = parseTimestamp(payload.issuedAt, "issuedAt");
  const expires = parseTimestamp(payload.expiresAt, "expiresAt");
  if (expires - issued > MAX_VALIDITY_MS || expires <= issued) throw recoveryError("APPROVAL_VALIDITY", "An approval is valid for at most 72 hours.");
  if (issued > ctx.dbNowMs + FUTURE_SKEW_MS) throw recoveryError("APPROVAL_FROM_FUTURE", "The approval is issued in the future.");
  if (!(ctx.dbNowMs < expires)) throw recoveryError("APPROVAL_EXPIRED", "The approval has expired.");
  const bound = [
    ["incidentId", ctx.packet.incidentId],
    ["groupId", ctx.packet.groupId],
    ["database", ctx.database],
    ["environment", ctx.environment],
    ["operatorId", ctx.operatorId],
    ["registryVersion", ctx.registryVersion],
    ["packetHash", ctx.packetHash],
    ["expectedPostReconciliationHash", ctx.packet.expectedPostReconciliationHash],
  ];
  for (const [field, expected] of bound) {
    if (payload[field] !== expected) throw recoveryError("APPROVAL_MISMATCH", `The approval is for another ${field}.`);
  }
  if (!HASH.test(payload.packetHash)) throw recoveryError("BAD_PAYLOAD", "packetHash malformed.");
  if (canonicalize(payload.steps) !== canonicalize(stepsOf(ctx.packet))) throw recoveryError("APPROVAL_MISMATCH", "The approval covers other steps.");
  return payload;
};

module.exports = { signSubmission, verifySubmission, approvalPayload, signApproval, verifyApproval, MAX_VALIDITY_MS, stepsOf };
