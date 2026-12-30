const { rateLimit } = require("express-rate-limit");

/** Per administrator or user; in memory, like authRateLimit.js. */
const perUser = (name, windowMs, limit, message) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => `${name}:${req.user.id}`,
    message: { success: false, code: "RATE_LIMITED", message },
  });

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const adminWriteLimiter = perUser(
  "admin-write",
  MINUTE,
  60,
  "Too many changes. Please wait a moment."
);

const testEmailLimiter = perUser(
  "announcement-test",
  HOUR,
  10,
  "Too many test emails. Please try again in an hour."
);

const emailCodeLimiter = perUser(
  "email-preference-code",
  HOUR,
  5,
  "Too many codes requested. Please try again in an hour."
);

module.exports = { adminWriteLimiter, testEmailLimiter, emailCodeLimiter };
