const { asyncHandler } = require("../../utils/split/asyncHandler");
const feed = require("../../services/split/feed.service");
const account = require("../../services/split/account.service");
const settlements = require("../../services/split/settlement.service");

/** Phase 6 (and the Phase 5 cross-group pending list): request ↔ response only. */
const ok = (res, data) => res.status(200).json({ success: true, data });

module.exports = {
  groupActivity: asyncHandler(async (req, res) => ok(res, await feed.groupActivity(req))),
  myActivity: asyncHandler(async (req, res) => ok(res, await feed.myActivity(req))),
  notifications: asyncHandler(async (req, res) => ok(res, await feed.listNotifications(req))),
  markRead: asyncHandler(async (req, res) => ok(res, await feed.markRead(req))),
  getPreferences: asyncHandler(async (req, res) => ok(res, await feed.getPreferences(req))),
  updatePreferences: asyncHandler(async (req, res) => ok(res, await feed.updatePreferences(req))),
  deletionCheck: asyncHandler(async (req, res) => {
    res.set("Cache-Control", "no-store");
    ok(res, await account.deletionCheck(req.user.id));
  }),
  pendingSettlements: asyncHandler(async (req, res) => ok(res, await settlements.pendingForUser(req))),
};
