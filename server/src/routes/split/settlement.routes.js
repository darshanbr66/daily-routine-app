const express = require("express");
const mongoose = require("mongoose");

const { authenticate } = require("../../middleware/auth.middleware");
const { loadGroupAccess, requireActiveMember, requireIdempotency } = require("../../middleware/split/groupAccess");
const { financialWriteLimiter } = require("../../middleware/split/rateLimits");
const { RESOURCE_TYPES } = require("../../models/split/SplitIdempotencyKey");
const { objectId } = require("../../services/split/validation");
const settlementService = require("../../services/split/settlement.service");
const c = require("../../controllers/split/settlement.controller");

/**
 * Phase 5 routes: settlements (payments, waivers, reversals) and their
 * transitions (API spec §3.7–3.9). Every write requires an Idempotency-Key
 * (CC-5), checked before the active-member check so a retry replays.
 * There is no route that confirms or cancels on anyone's behalf.
 * Reminders (Phase 6.1) never change a settlement's state.
 */
const router = express.Router();

const replay = (req, record) => settlementService.resultFor(req.user, req.split.groupId, record.r.id);
const newId = () => new mongoose.Types.ObjectId();
const settlementIdParam = (req) => objectId(req.params.settlementId, "Settlement");
const body = (req) => req.body || {};

const createKey = requireIdempotency(RESOURCE_TYPES.settlement, { resourceId: newId, fingerprintBody: body, replay });
const actionKey = (action) =>
  requireIdempotency(RESOURCE_TYPES.settlement, {
    resourceId: settlementIdParam,
    fingerprintBody: (req) => ({ action, body: body(req) }),
    replay,
  });
const reversalKey = requireIdempotency(RESOURCE_TYPES.settlement, {
  resourceId: newId,
  fingerprintBody: (req) => ({ reverses: String(req.params.settlementId), body: body(req) }),
  replay,
});

const read = [authenticate, loadGroupAccess];
const money = [authenticate, financialWriteLimiter, loadGroupAccess];
const base = "/groups/:groupId/settlements";

router.get(base, ...read, c.list);
router.post(base, ...money, createKey, requireActiveMember, c.recordPayment);
router.post("/groups/:groupId/waivers", ...money, createKey, requireActiveMember, c.recordWaiver);
router.get(`${base}/:settlementId`, ...read, c.getOne);
router.get(`${base}/:settlementId/transitions`, ...read, c.transitions);
router.post(`${base}/:settlementId/confirm`, ...money, actionKey("confirm"), requireActiveMember, c.confirm);
router.post(`${base}/:settlementId/reject`, ...money, actionKey("reject"), requireActiveMember, c.reject);
router.post(`${base}/:settlementId/cancel`, ...money, actionKey("cancel"), requireActiveMember, c.cancel);
router.post(`${base}/:settlementId/remind`, ...money, actionKey("remind"), requireActiveMember, c.remind);
router.post(`${base}/:settlementId/reversal`, ...money, reversalKey, requireActiveMember, c.requestReversal);

module.exports = router;
