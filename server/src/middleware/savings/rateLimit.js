const { rateLimit } = require("express-rate-limit");

const WRITES_PER_MINUTE = 300;

/** Per user. High enough to tick a whole month in one go. */
const savingsWriteLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: WRITES_PER_MINUTE,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `savings-write:${req.user.id}`,
  message: {
    success: false,
    code: "RATE_LIMITED",
    message: "Too many changes. Please wait a moment.",
  },
});

const CODES_PER_HOUR = 5;

/** Per user: emails to an address that isn't confirmed yet. */
const reminderCodeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: CODES_PER_HOUR,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `savings-reminder-code:${req.user.id}`,
  message: {
    success: false,
    code: "RATE_LIMITED",
    message: "Too many codes requested. Please try again in an hour.",
  },
});

/** Per IP: the Copy code page needs no sign-in. */
const codeViewLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    code: "RATE_LIMITED",
    message: "Too many requests. Please try again in a few minutes.",
  },
});

module.exports = { codeViewLimiter, reminderCodeLimiter, savingsWriteLimiter, WRITES_PER_MINUTE };
