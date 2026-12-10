const { asyncHandler } = require("../../utils/split/asyncHandler");
const { objectId } = require("../../services/split/validation");
const settlements = require("../../services/split/settlement.service");

/**
 * Settlement controllers (Phase 5; API spec §3.7–3.9). Request ↔ response
 * only: rules and authorization live in settlement.service.js.
 */
const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });
const written = (res, outcome, status = 200) => {
  if (outcome.replayed) res.set("Idempotent-Replayed", "true");
  const { replayed, ...data } = outcome;
  return ok(res, data, replayed ? 200 : status);
};
const sid = (req) => objectId(req.params.settlementId, "Settlement");

module.exports = {
  recordPayment: asyncHandler(async (req, res) => written(res, await settlements.recordPayment(req.user, req.split.groupId, req.body, req.split.idempotency), 201)),
  recordWaiver: asyncHandler(async (req, res) => written(res, await settlements.recordWaiver(req.user, req.split.groupId, req.body, req.split.idempotency), 201)),
  requestReversal: asyncHandler(async (req, res) => written(res, await settlements.requestReversal(req.user, req.split.groupId, sid(req), req.body, req.split.idempotency), 201)),
  confirm: asyncHandler(async (req, res) => written(res, await settlements.confirm(req.user, req.split.groupId, sid(req), req.body, req.split.idempotency))),
  reject: asyncHandler(async (req, res) => written(res, await settlements.reject(req.user, req.split.groupId, sid(req), req.body, req.split.idempotency))),
  cancel: asyncHandler(async (req, res) => written(res, await settlements.cancel(req.user, req.split.groupId, sid(req), req.body, req.split.idempotency))),
  remind: asyncHandler(async (req, res) => written(res, await settlements.remind(req.user, req.split.groupId, sid(req), req.split.idempotency))),
  list: asyncHandler(async (req, res) => ok(res, await settlements.list(req))),
  getOne: asyncHandler(async (req, res) => ok(res, await settlements.getOne(req, req.params.settlementId))),
  transitions: asyncHandler(async (req, res) => res.status(200).json({ success: true, ...(await settlements.transitions(req, req.params.settlementId)) })),
};
