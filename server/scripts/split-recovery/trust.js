/**
 * Production trust anchor for Split & Settle recovery (phase-4 plan §8.1,
 * R3, S3; ADR-023).
 *
 * THIS SHIPS EMPTY, so production recovery is DISABLED: in production the
 * tooling refuses every action except read-only reconciliation, the
 * snapshot probe and `lock`. It may be filled only when three independent
 * people hold the operator, reviewer and key-custodian roles, through a
 * reviewed code change that pins the custodian's raw Ed25519 public key
 * (base64url) and its key id ("ed25519:" + hex SHA-256 of the raw key).
 */
module.exports = Object.freeze({
  custodianKeyId: "",
  custodianPublicKey: "",
});
