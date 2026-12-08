const SplitGroup = require("../../models/split/SplitGroup");
const { SplitError } = require("../../utils/split/SplitError");
const { resolveAccess } = require("../../services/split/access.service");
const { verifiedGroupView } = require("../../services/split/balance.service");
const idempotency = require("../../services/split/idempotency.service");
const { objectId } = require("../../services/split/validation");

/**
 * loadGroupAccess (security §3.1): invalid id, unknown or deleted group,
 * non-member (including app admins) → 404, so the API is never an
 * existence oracle. Sets req.split = { groupId, group, access }.
 */
const loadGroupAccess = async (req, res, next) => {
  try {
    const groupId = objectId(req.params.groupId, "Group");
    const group = await SplitGroup.findById(groupId).lean();
    const access = resolveAccess(group, req.user.id);
    if (!access) throw new SplitError(404, "NOT_FOUND", "Group not found.");
    req.split = { groupId, group, access };
    return next();
  } catch (error) {
    return next(error);
  }
};

/** Every mutating group route: former members are read-only (403). */
const requireActiveMember = (req, res, next) => {
  if (req.split && req.split.access.level === "active") return next();
  return next(
    new SplitError(403, "READ_ONLY_FORMER_MEMBER", "You are no longer a member of this group, so you can only view it.")
  );
};

/**
 * Required Idempotency-Key for financial mutations (API §1). Runs before
 * requireActiveMember so a retry of a request that already succeeded
 * (e.g. "leave", after which the caller is a former member) replays the
 * original result instead of failing.
 *
 * Same key + same request → 200 with the current state and
 * `Idempotent-Replayed: true`. Same key + different request → 422.
 */
const groupReplay = async (req) => {
  const fresh = await SplitGroup.findById(req.split.groupId).lean();
  const access = resolveAccess(fresh, req.user.id);
  return access ? verifiedGroupView(fresh, access) : { id: String(req.split.groupId) };
};

/**
 * Options (Phase 3):
 *   resourceId(req)      — id stored in a new record (default: the group id)
 *   fingerprintBody(req) — body used for the fingerprint (default: req.body)
 *   replay(req, record)  — data returned for a replay (default: group view)
 */
const requireIdempotency = (resourceType, options = {}) => async (req, res, next) => {
  try {
    const resourceId = options.resourceId ? options.resourceId(req) : req.split.groupId;
    const body = options.fingerprintBody ? options.fingerprintBody(req) : undefined;
    const key = idempotency.describe(req, resourceType, resourceId, body);
    const record = await idempotency.find(key);
    if (record) {
      idempotency.assertSameRequest(record, key);
      const data = options.replay ? await options.replay(req, record) : await groupReplay(req);
      res.set("Idempotent-Replayed", "true");
      return res.status(200).json({ success: true, data });
    }
    req.split.idempotency = key;
    return next();
  } catch (error) {
    return next(error);
  }
};

module.exports = { loadGroupAccess, requireActiveMember, requireIdempotency };
