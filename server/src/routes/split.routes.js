const express = require("express");

const { authenticate } = require("../middleware/auth.middleware");
const { loadGroupAccess, requireActiveMember, requireIdempotency, redactionNet } = require("../middleware/split/groupAccess");
const { groupWriteLimiter, inviteLimiter } = require("../middleware/split/rateLimits");
const { splitErrorHandler } = require("../middleware/split/splitErrorHandler");
const { RESOURCE_TYPES } = require("../models/split/SplitIdempotencyKey");
const c = require("../controllers/split/group.controller");

/**
 * /api/v1/split — Split & Settle (Phase 2: groups, members, invites;
 * Phase 3: expenses, receipts and preview in routes/split/expense.routes.js).
 * Mounted by routes/index.js only while SPLIT_SETTLE_ENABLED=true.
 *
 * Every route needs a signed-in user except the invite preview. Group
 * routes resolve access first (404 for non-members, including app
 * admins); writes need an active member; leave, remove and ownership
 * transfer need an Idempotency-Key.
 */
const router = express.Router();

// Phase 4 (S6): last-line redaction of every response about a locked group
router.use(redactionNet);

const group = [authenticate, loadGroupAccess];
const write = [authenticate, groupWriteLimiter, loadGroupAccess];
const idempotent = [...write, requireIdempotency(RESOURCE_TYPES.member)];

// Public invite preview (rate-limited per IP)
router.get("/invites/:token", inviteLimiter, c.previewInvite);
router.post("/invites/:token/accept", inviteLimiter, authenticate, c.acceptInvite);

// My groups / create / direct
router.get("/groups", authenticate, c.listGroups);
router.post("/groups", authenticate, groupWriteLimiter, c.createGroup);
router.post("/direct", authenticate, groupWriteLimiter, c.getOrCreateDirect);

// One group
router.get("/groups/:groupId", ...group, c.getGroup);
router.patch("/groups/:groupId", ...write, requireActiveMember, c.updateGroup);
router.delete("/groups/:groupId", ...write, requireActiveMember, c.deleteGroup);
router.post("/groups/:groupId/archive", ...write, requireActiveMember, c.archiveGroup);
router.post("/groups/:groupId/unarchive", ...write, requireActiveMember, c.unarchiveGroup);
router.post("/groups/:groupId/transfer-ownership", ...idempotent, requireActiveMember, c.transferOwnership);
router.post("/groups/:groupId/leave", ...idempotent, requireActiveMember, c.leaveGroup);

// Members and invites
router.post("/groups/:groupId/members", ...write, requireActiveMember, c.addMember);
router.patch("/groups/:groupId/members/:memberId", ...write, requireActiveMember, c.updateMember);
router.delete("/groups/:groupId/members/:memberId", ...idempotent, requireActiveMember, c.removeMember);
router.post("/groups/:groupId/members/:memberId/invite", ...write, requireActiveMember, c.createInvite);
router.post("/groups/:groupId/members/:memberId/invite/email", ...write, requireActiveMember, c.emailInvite);
router.delete("/groups/:groupId/members/:memberId/invite", ...write, requireActiveMember, c.revokeInvites);

// Phase 3: expenses, receipts, preview
router.use(require("./split/expense.routes"));

// Phase 4: balances (verified, sequence-bounded; redacted while locked)
router.use(require("./split/balance.routes"));

// Phase 5: settlements (payments, waivers, reversals; explicit confirmation only)
router.use(require("./split/settlement.routes"));

// Phase 6: activity, notifications, preferences, deletion check
router.use(require("./split/me.routes"));

// Phase 7: overall balances, dashboard, analytics, personal expenses
router.use(require("./split/overview.routes"));

// Unknown split routes: module-style 404
router.use((req, res) => res.status(404).json({ success: false, code: "NOT_FOUND", message: "Route not found." }));

router.use(splitErrorHandler);

module.exports = router;
