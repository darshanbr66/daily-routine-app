/**
 * Request URLs carry link tokens (/shares/public/<token>/...), and a
 * token is a credential: anyone who reads it from a log can open the
 * note with its permission. Logs get the URL with tokens replaced.
 */
const TOKEN_PATHS = [
  // Note links (public links and share links)
  /(\/shares\/public\/)[^/?#]+/g,
  // Unsubscribe links in announcements
  /(\/announcements\/unsubscribe\/)[^/?#]+/g,
];

const redactUrl = (url = "") =>
  TOKEN_PATHS.reduce(
    (value, pattern) => value.replace(pattern, "$1[redacted]"),
    String(url)
  );

module.exports = { redactUrl };
