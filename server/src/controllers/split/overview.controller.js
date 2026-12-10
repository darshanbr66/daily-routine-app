const { asyncHandler } = require("../../utils/split/asyncHandler");
const overview = require("../../services/split/overview.service");
const personal = require("../../services/split/personal.service");
const { objectId } = require("../../services/split/validation");

/** Phase 7: request ↔ response only. */
const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });
const written = (res, data, status) => ok(res, data, status);

module.exports = {
  balances: asyncHandler(async (req, res) => ok(res, await overview.overallBalances(req.user.id))),
  person: asyncHandler(async (req, res) => ok(res, await overview.personBalance(req.user.id, req.params.key))),
  dashboardSummary: asyncHandler(async (req, res) => ok(res, await overview.dashboardSummary(req.user.id))),
  dashboard: asyncHandler(async (req, res) => ok(res, await overview.dashboardHome(req.user.id))),
  spending: asyncHandler(async (req, res) => ok(res, await overview.spendingReport(req))),
  listPersonal: asyncHandler(async (req, res) => ok(res, await personal.list(req))),
  getPersonal: asyncHandler(async (req, res) => ok(res, await personal.getOne(req))),
  createPersonal: asyncHandler(async (req, res) => written(res, await personal.create(req.user, req.body, req.split.idempotency), 201)),
  updatePersonal: asyncHandler(async (req, res) => written(res, await personal.update(req.user, objectId(req.params.expenseId, "Expense"), req.body, req.split.idempotency), 200)),
  removePersonal: asyncHandler(async (req, res) => written(res, await personal.remove(req.user, objectId(req.params.expenseId, "Expense"), req.query.version, req.split.idempotency), 200)),
  restorePersonal: asyncHandler(async (req, res) => written(res, await personal.restore(req.user, objectId(req.params.expenseId, "Expense"), (req.body || {}).version, req.split.idempotency), 200)),
};
