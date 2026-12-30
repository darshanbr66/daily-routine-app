const express = require("express");

const {
  register,
  login,
  refresh,
  logout,
  logoutAll,
  forgotPassword,
  resetPassword,
  me,
} = require("../controllers/auth.controller");

const {
  authenticate,
} = require("../middleware/auth.middleware");

const {
  loginLimiters,
  registerLimiter,
  refreshLimiter,
} = require("../middleware/authRateLimit");

const { rateLimit } = require("express-rate-limit");

const router = express.Router();

/**
 * Per client IP (see TRUST_PROXY in app.js). Reset emails also have a
 * per-account cooldown in the service; the message is the same for
 * every address, so it reveals nothing about who is registered.
 */
const limiter = (limit, message) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { success: false, message },
  });

const forgotPasswordLimiter = limiter(
  5,
  "Too many password reset requests. Please try again in a few minutes."
);

const resetPasswordLimiter = limiter(
  10,
  "Too many attempts. Please try again in a few minutes."
);

/**
 * Authentication
 */
router.post(
  "/register",
  registerLimiter,
  register
);

router.post(
  "/login",
  loginLimiters,
  login
);

router.post(
  "/refresh",
  refreshLimiter,
  refresh
);

router.post(
  "/logout",
  logout
);

/**
 * Password
 */
router.post(
  "/forgot-password",
  forgotPasswordLimiter,
  forgotPassword
);

router.post(
  "/reset-password/:token",
  resetPasswordLimiter,
  resetPassword
);

/**
 * Protected Routes
 */
router.post(
  "/logout-all",
  authenticate,
  logoutAll
);

router.get(
  "/me",
  authenticate,
  me
);

module.exports = router;