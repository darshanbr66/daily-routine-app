const express = require("express");

const { authenticate } = require("../../middleware/auth.middleware");
const { loadGroupAccess } = require("../../middleware/split/groupAccess");
const c = require("../../controllers/split/balance.controller");

/**
 * Phase 4 balance reads (phase-4 plan §6.4). Access: active members see
 * the whole group; former members only their own row and history (404
 * for anyone else's); non-members, including app admins, get 404.
 */
const router = express.Router();

const read = [authenticate, loadGroupAccess];

router.get("/groups/:groupId/balances", ...read, c.getBalances);
router.get("/groups/:groupId/balances/:memberId", ...read, c.getMemberBalance);

module.exports = router;
