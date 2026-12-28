/**
 * The one definition of an account email address, for every place that
 * stores one or sends to one.
 *
 * Deliberately narrower than the RFCs: no display names, comments, quoted
 * or list syntax. Mail libraries read "a@x.com, b@y.com" or
 * "me <a@x.com>" as instructions about recipients, so an address may only
 * contain characters that can never mean that.
 */
const MAX_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;

const ATOM = "[a-z0-9!#$%&'*+/=?^_`{|}~-]+";
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const ADDRESS = new RegExp(
  `^${ATOM}(?:\\.${ATOM})*@(?:${LABEL}\\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$`,
  "i"
);

/** As stored and looked up: trimmed, lower case. "" if it isn't text. */
const normalizeEmail = (value) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";

/** Exactly one plain address, already trimmed. */
const isValidEmail = (value) =>
  typeof value === "string" &&
  value.length <= MAX_LENGTH &&
  value.indexOf("@") <= MAX_LOCAL_LENGTH &&
  ADDRESS.test(value);

module.exports = { normalizeEmail, isValidEmail };
