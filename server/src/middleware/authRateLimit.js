const crypto = require("node:crypto");
const { rateLimit } = require("express-rate-limit");

const { normalizeEmail } = require("../utils/email");

/**
 * Limits for signing in, registering and refreshing.
 *
 * Counts are kept in this process's memory (no Redis, by decision): they
 * start again after a restart, and every server or process counts on its
 * own, so N of them together allow up to N times each limit. See
 * docs/04_Authentication.md.
 *
 * Per-IP limits are loose on purpose: until TRUST_PROXY is settled
 * (docs/10_Deployment.md) many people can share Vercel's address. The
 * per-account limit is what stops password guessing.
 */
const MINUTE = 60 * 1000;

const LOGIN_FAILURES_PER_ACCOUNT = 10;
const LOGINS_PER_IP = 300;
const REGISTRATIONS_PER_IP = 100;
const REFRESHES_PER_SESSION = 30;

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

const limiter = ({ minutes, limit, message, ...options }) =>
  rateLimit({
    windowMs: minutes * MINUTE,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { success: false, code: "RATE_LIMITED", message },
    ...options,
  });

const TOO_MANY_LOGINS = "Too many sign-in attempts. Please try again in 15 minutes.";

const loginIpLimiter = limiter({ minutes: 15, limit: LOGINS_PER_IP, message: TOO_MANY_LOGINS });

/** Only failures count. The same for addresses without an account. */
const loginAccountLimiter = limiter({
  minutes: 15,
  limit: LOGIN_FAILURES_PER_ACCOUNT,
  message: TOO_MANY_LOGINS,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `login:${sha256(normalizeEmail(req.body?.email))}`,
});

const registerLimiter = limiter({
  minutes: 60,
  limit: REGISTRATIONS_PER_IP,
  message: "Too many registrations. Please try again in an hour.",
});

const refreshLimiter = limiter({
  minutes: 1,
  limit: REFRESHES_PER_SESSION,
  message: "Too many requests. Please wait a moment.",
  // Without a cookie there is nothing to look up
  skip: (req) => typeof req.cookies?.refreshToken !== "string",
  keyGenerator: (req) => `refresh:${sha256(req.cookies.refreshToken)}`,
});

module.exports = {
  loginLimiters: [loginIpLimiter, loginAccountLimiter],
  registerLimiter,
  refreshLimiter,
  LOGIN_FAILURES_PER_ACCOUNT,
  REFRESHES_PER_SESSION,
};
