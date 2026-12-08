const { rateLimit } = require("express-rate-limit");

/**
 * Split & Settle rate limits (security §7):
 *   group/member changes   30 / min per user
 *   invite preview/accept  20 / 15 min per IP (see TRUST_PROXY in app.js)
 *   financial writes       60 / min per user        (Phase 3)
 *   split preview         120 / min per user        (Phase 3)
 *   receipt uploads        20 / 10 min per user     (Phase 3)
 * Limits are read per request so tests can raise or lower them.
 */
const fromEnv = (name, fallback) => () => {
  const raw = process.env[name] || "";
  if (!/^[1-9][0-9]{0,6}$/.test(raw)) return fallback;
  return Number(raw);
};

const limited = (message) => ({ success: false, code: "RATE_LIMITED", message });

const groupWriteLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: fromEnv("SPLIT_GROUP_WRITE_LIMIT", 30),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `split-write:${req.user.id}`,
  message: limited("Too many changes. Please wait a moment."),
});

const inviteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: fromEnv("SPLIT_INVITE_LIMIT", 20),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: limited("Too many invite requests from this network. Try again in a few minutes."),
});

// Phase 3 (security §7)
const financialWriteLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: fromEnv("SPLIT_FINANCIAL_WRITE_LIMIT", 60),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `split-money:${req.user.id}`,
  message: limited("Too many changes. Please wait a moment."),
});

const previewLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: fromEnv("SPLIT_PREVIEW_LIMIT", 120),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `split-preview:${req.user.id}`,
  message: limited("Too many calculations. Please wait a moment."),
});

const receiptLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: fromEnv("SPLIT_RECEIPT_LIMIT", 20),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `split-receipt:${req.user.id}`,
  message: limited("Too many receipt uploads. Try again in a few minutes."),
});

module.exports = { groupWriteLimiter, inviteLimiter, financialWriteLimiter, previewLimiter, receiptLimiter };
