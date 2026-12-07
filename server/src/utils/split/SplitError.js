/**
 * Typed error for the Split & Settle module.
 *
 * - status:  HTTP status the module's error middleware will use (added in
 *            a later phase; the engine itself never touches HTTP).
 * - code:    stable machine-readable code (financial rules §8, API spec
 *            "Error codes"). Clients and tests match on the code, never
 *            on the message.
 * - details: JSON-safe object or null. Never contains personal data.
 */
class SplitError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.name = "SplitError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** 400 — the request has the wrong shape or type (API spec: VALIDATION_ERROR). */
const validationError = (field, message) =>
  new SplitError(400, "VALIDATION_ERROR", message, { fields: [{ field, message }] });

/** 422 — well-formed input that breaks a financial rule (financial rules §8). */
const financialError = (code, message, details = null) =>
  new SplitError(422, code, message, details);

/**
 * 500 — an internal guarantee failed (for example shares that don't add
 * up). This must never happen; it signals a bug and stops the operation
 * instead of storing a wrong result.
 */
const invariantError = (message, details = null) =>
  new SplitError(500, "ENGINE_INVARIANT_VIOLATION", message, details);

module.exports = {
  SplitError,
  validationError,
  financialError,
  invariantError,
};
