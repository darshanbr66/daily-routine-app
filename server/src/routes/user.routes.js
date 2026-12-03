const express = require("express");

const router = express.Router();

const {
  authenticate,
} = require("../middleware/auth.middleware");

const userController = require("../controllers/user.controller");

const { rateLimit } = require("express-rate-limit");

// Typing in the share dialog fires debounced searches; cap per user
// so the directory can't be scraped quickly.
const userSearchLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `user:${req.user.id}`,
  message: {
    success: false,
    message: "Too many searches. Please wait a moment.",
  },
});

/**
 * Search registered users (share recipient suggestions)
 */
router.get(
  "/search",
  authenticate,
  userSearchLimiter,
  userController.searchUsers
);

router.get(
  "/profile",
  authenticate,
  userController.getProfile
);

router.patch(
  "/profile",
  authenticate,
  userController.updateProfile
);

router.patch(
  "/change-password",
  authenticate,
  userController.changePassword
);


module.exports = router;