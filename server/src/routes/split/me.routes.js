const express = require("express");

const { authenticate } = require("../../middleware/auth.middleware");
const { loadGroupAccess } = require("../../middleware/split/groupAccess");
const { groupWriteLimiter } = require("../../middleware/split/rateLimits");
const c = require("../../controllers/split/me.controller");

/**
 * Phase 6 routes: activity feeds, notifications, preferences and the
 * account-deletion check (API §2, §3.11, §3.11a), plus the Phase 5
 * cross-group pending list. Everything is scoped to the signed-in user;
 * there is no route for anyone else's records and none for administrators.
 */
const router = express.Router();

router.get("/groups/:groupId/activity", authenticate, loadGroupAccess, c.groupActivity);
router.get("/activity", authenticate, c.myActivity);
router.get("/notifications", authenticate, c.notifications);
router.post("/notifications/read", authenticate, groupWriteLimiter, c.markRead);
router.get("/preferences", authenticate, c.getPreferences);
router.patch("/preferences", authenticate, groupWriteLimiter, c.updatePreferences);
router.get("/account/deletion-check", authenticate, c.deletionCheck);
router.get("/settlements/pending", authenticate, c.pendingSettlements);

module.exports = router;
