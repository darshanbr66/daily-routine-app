const jpeg = require("./jpeg");
const png = require("./png");
const webp = require("./webp");

/**
 * Sanitizer registry (security §6.3, ADR-018): the upload allow-list is
 * derived from it. Each entry: { name, version, sanitize(buffer) → buffer,
 * verify(buffer) → true | throws }. Adding a format later means adding an
 * entry that meets the same contract (sanitize + independent verify +
 * fail closed) and a new ADR.
 */
const SANITIZERS = Object.freeze({
  "image/jpeg": jpeg,
  "image/png": png,
  "image/webp": webp,
});

const SUPPORTED_TYPES = Object.freeze(Object.keys(SANITIZERS));

module.exports = { SANITIZERS, SUPPORTED_TYPES };
