const express = require("express");
const mongoose = require("mongoose");

const { authenticate } = require("../../middleware/auth.middleware");
const { requireIdempotency } = require("../../middleware/split/groupAccess");
const { groupWriteLimiter } = require("../../middleware/split/rateLimits");
const { RESOURCE_TYPES } = require("../../models/split/SplitIdempotencyKey");
const { objectId } = require("../../services/split/validation");
const personal = require("../../services/split/personal.service");
const c = require("../../controllers/split/overview.controller");

/**
 * Phase 7 routes: overall balances (ADR-026), dashboard card and module
 * home, spending analytics, personal expenses. All scoped to the signed-in
 * user. Personal expense writes require an Idempotency-Key (CC-5).
 */
const router = express.Router();

const scoped = (req, res, next) => {
  req.split = req.split || {};
  next();
};
const personalReplay = (req, record) => personal.resultFor(req.user.id, record.r.id);
const createKey = requireIdempotency(RESOURCE_TYPES.personalExpense, { resourceId: () => new mongoose.Types.ObjectId(), replay: personalReplay });
const changeKey = (action) =>
  requireIdempotency(RESOURCE_TYPES.personalExpense, {
    resourceId: (req) => objectId(req.params.expenseId, "Expense"),
    fingerprintBody: (req) => ({ action, body: req.body || {}, version: req.query.version || null }),
    replay: personalReplay,
  });
const write = [authenticate, groupWriteLimiter, scoped];

router.get("/balances", authenticate, c.balances);
router.get("/balances/people/:key", authenticate, c.person);
router.get("/dashboard/summary", authenticate, c.dashboardSummary);
router.get("/dashboard", authenticate, c.dashboard);
router.get("/reports/spending", authenticate, c.spending);

router.get("/personal/expenses", authenticate, c.listPersonal);
router.get("/personal/expenses/:expenseId", authenticate, c.getPersonal);
router.post("/personal/expenses", ...write, createKey, c.createPersonal);
router.put("/personal/expenses/:expenseId", ...write, changeKey("edit"), c.updatePersonal);
router.delete("/personal/expenses/:expenseId", ...write, changeKey("delete"), c.removePersonal);
router.post("/personal/expenses/:expenseId/restore", ...write, changeKey("restore"), c.restorePersonal);

module.exports = router;
