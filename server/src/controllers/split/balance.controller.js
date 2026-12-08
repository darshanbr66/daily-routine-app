const { asyncHandler } = require("../../utils/split/asyncHandler");
const { validationError } = require("../../utils/split/SplitError");
const balanceService = require("../../services/split/balance.service");

/**
 * Balances (phase-4 plan §6.4). Read-only: no endpoint can lock, unlock,
 * reconcile or correct anything.
 */
const ok = (res, data) => res.status(200).json({ success: true, data });

const onlyQuery = (query, allowed) => {
  for (const name of Object.keys(query)) {
    if (!allowed.includes(name)) throw validationError(name, `Unknown query parameter "${name}".`);
  }
  for (const name of allowed) {
    if (query[name] !== undefined && typeof query[name] !== "string") throw validationError(name, `${name} must be a single value.`);
  }
};

/** GET /groups/:groupId/balances?view=suggested|pairwise */
const getBalances = asyncHandler(async (req, res) => {
  onlyQuery(req.query, ["view"]);
  ok(res, await balanceService.balancesResponse(req.split.group, req.split.access, { view: req.query.view }));
});

/** GET /groups/:groupId/balances/:memberId?cursor=… */
const getMemberBalance = asyncHandler(async (req, res) => {
  onlyQuery(req.query, ["cursor"]);
  ok(res, await balanceService.memberDetail(req.split.group, req.split.access, req.params.memberId, { cursor: req.query.cursor }));
});

module.exports = { getBalances, getMemberBalance };
