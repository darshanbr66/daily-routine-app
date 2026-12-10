const { asyncHandler } = require("../../utils/split/asyncHandler");
const { validationError } = require("../../utils/split/SplitError");
const { RESOURCE_TYPES } = require("../../models/split/SplitIdempotencyKey");
const idempotency = require("../../services/split/idempotency.service");
const groupService = require("../../services/split/group.service");
const memberService = require("../../services/split/member.service");
const inviteService = require("../../services/split/invite.service");
const { verifiedGroupView } = require("../../services/split/balance.service");
const { objectId } = require("../../services/split/validation");

/**
 * Controllers: request ↔ DTO ↔ response only (backend architecture §3).
 * Business rules and authorization live in the services.
 */
const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });

const replayAware = (res, outcome, status = 200) => {
  if (outcome.replayed) res.set("Idempotent-Replayed", "true");
  return ok(res, outcome.view, outcome.replayed ? 200 : status);
};

const listGroups = asyncHandler(async (req, res) => {
  const include = req.query.include;
  if (include !== undefined && include !== "former") throw validationError("include", 'include may only be "former".');
  ok(res, await groupService.listGroups(req.user, { includeFormer: include === "former" }));
});

const createGroup = asyncHandler(async (req, res) => {
  // Idempotency-Key is optional here (not a financial mutation) but honoured when sent
  const key = req.get("Idempotency-Key") ? idempotency.describe(req, RESOURCE_TYPES.group, null) : null;
  replayAware(res, await groupService.createGroup(req.user, req.body, key), 201);
});

const getGroup = asyncHandler(async (req, res) => {
  ok(res, await verifiedGroupView(req.split.group, req.split.access));
});

const updateGroup = asyncHandler(async (req, res) => {
  ok(res, await groupService.updateGroup(req.user, req.split.groupId, req.body));
});

const archiveGroup = asyncHandler(async (req, res) => {
  ok(res, await groupService.setArchived(req.user, req.split.groupId, true));
});

const unarchiveGroup = asyncHandler(async (req, res) => {
  ok(res, await groupService.setArchived(req.user, req.split.groupId, false));
});

const deleteGroup = asyncHandler(async (req, res) => {
  ok(res, await groupService.deleteGroup(req.user, req.split.groupId));
});

const transferOwnership = asyncHandler(async (req, res) => {
  replayAware(res, await groupService.transferOwnership(req.user, req.split.groupId, req.body, req.split.idempotency));
});

const addMember = asyncHandler(async (req, res) => {
  const { view, memberId } = await memberService.addMember(req.user, req.split.groupId, req.body);
  ok(res, { ...view, addedMemberId: memberId }, 201);
});

const updateMember = asyncHandler(async (req, res) => {
  const memberId = objectId(req.params.memberId, "Member");
  ok(res, await memberService.updateMember(req.user, req.split.groupId, memberId, req.body));
});

const removeMember = asyncHandler(async (req, res) => {
  const memberId = objectId(req.params.memberId, "Member");
  replayAware(res, await memberService.removeMember(req.user, req.split.groupId, memberId, req.split.idempotency));
});

const leaveGroup = asyncHandler(async (req, res) => {
  replayAware(res, await memberService.leaveGroup(req.user, req.split.groupId, req.split.idempotency));
});

const createInvite = asyncHandler(async (req, res) => {
  const memberId = objectId(req.params.memberId, "Member");
  // the token is shown once: never cache this response
  res.set("Cache-Control", "no-store");
  ok(res, await inviteService.createInvite(req.user, req.split.groupId, memberId), 201);
});

const emailInvite = asyncHandler(async (req, res) => {
  const memberId = objectId(req.params.memberId, "Member");
  ok(res, await inviteService.emailInvite(req.user, req.split.groupId, memberId), 202);
});

const revokeInvites = asyncHandler(async (req, res) => {
  const memberId = objectId(req.params.memberId, "Member");
  ok(res, await inviteService.revokeInvites(req.user, req.split.groupId, memberId));
});

const previewInvite = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  ok(res, await inviteService.previewInvite(req.params.token));
});

const acceptInvite = asyncHandler(async (req, res) => {
  ok(res, await inviteService.acceptInvite(req.user, req.params.token));
});

const getOrCreateDirect = asyncHandler(async (req, res) => {
  const { created, view } = await groupService.getOrCreateDirect(req.user, req.body);
  ok(res, view, created ? 201 : 200);
});

module.exports = {
  emailInvite,
  listGroups,
  createGroup,
  getGroup,
  updateGroup,
  archiveGroup,
  unarchiveGroup,
  deleteGroup,
  transferOwnership,
  addMember,
  updateMember,
  removeMember,
  leaveGroup,
  createInvite,
  revokeInvites,
  previewInvite,
  acceptInvite,
  getOrCreateDirect,
};
