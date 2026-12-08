/**
 * Idempotency keys for leave / remove / transfer ownership (API §1).
 * One key per user intent: the hooks create it when the confirm dialog
 * opens and reuse it for retries, so a retried request never applies
 * twice. Uses the Web Crypto API (no Math.random).
 */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export const newIdempotencyKey = (cryptoImpl = globalThis.crypto) => {
  if (cryptoImpl && typeof cryptoImpl.randomUUID === "function") return cryptoImpl.randomUUID();
  const bytes = new Uint8Array(24);
  cryptoImpl.getRandomValues(bytes);
  return Array.from(bytes, (byte) => ALPHABET[byte & 63]).join("");
};

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
