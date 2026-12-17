/**
 * Note link tokens are credentials: anyone who reads one can open the
 * note with its permission. Console logs get URLs with them replaced.
 * Mirrors server/src/utils/redactUrl.js.
 */
export const redactUrl = (url = "") =>
  String(url ?? "")
    // API paths: /shares/public/<token>/...
    .replace(/(\/shares\/public\/)[^/?#]+/g, "$1[redacted]")
    // Page paths: /s/<token>
    .replace(/(^|\/)s\/[^/?#]+/g, "$1s/[redacted]");
