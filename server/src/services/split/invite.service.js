const crypto = require("node:crypto");

const SplitGroup = require("../../models/split/SplitGroup");
const SplitInvite = require("../../models/split/SplitInvite");
const { INVITE_TTL_DAYS } = require("../../models/split/SplitInvite");
const { SplitError } = require("../../utils/split/SplitError");
const { runFinanceTransaction } = require("./transaction");
const { gate } = require("./groupGate");
const activity = require("./activity.service");
const access = require("./access.service");
const { can, assertAllowed, isPlaceholder } = require("./permissions");
const groups = require("./group.service");

/**
 * Invite links for placeholder members (security §3.6, FR-2.5).
 *
 *   - 32 random bytes, base64url; only the SHA-256 hash is stored.
 *   - 14-day expiry, single use (conditional update), revocable; creating
 *     a new invite revokes the member's previous open invites.
 *   - The preview reveals only the group name/icon, the inviter's and the
 *     placeholder's display names.
 *   - Accepting requires sign-in; the user must not already have a member
 *     record in the group (active or former); anonymized members can never
 *     be linked. The placeholder's email is never used to link anyone.
 *   - Invalid, expired, used and revoked tokens all answer the same 404.
 */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

const inviteNotFound = () =>
  new SplitError(404, "INVITE_NOT_FOUND", "This invite link is not valid. It may have expired, been used or been revoked.");

const notEligible = (message) => new SplitError(422, "MEMBER_NOT_ELIGIBLE", message);

const openInviteFilter = (now) => ({ acceptedAt: null, revokedAt: null, expiresAt: { $gt: now } });

/* ------------------------------------------------------------------ */
/* Create / revoke (owner, admin)                                       */
/* ------------------------------------------------------------------ */

const createInvite = async (user, groupId, memberId) => {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * DAY_MS);

  await runFinanceTransaction({}, async (session) => {
    const group = await gate(groupId, session);
    const actor = groups.actorIn(group, user.id);
    const target = group.members.id(memberId);
    if (!target) throw new SplitError(404, "NOT_FOUND", "Member not found.");
    assertAllowed(can.manageMember(group, actor, target), group, "Only the owner or an admin can invite placeholders.");
    if (target.status !== "active" || !isPlaceholder(target)) {
      throw notEligible("Invites are only for active placeholder members (people without an account in this group).");
    }
    await SplitInvite.updateMany(
      { group: group._id, member: target._id, acceptedAt: null, revokedAt: null },
      { $set: { revokedAt: new Date() } },
      { session }
    );
    await SplitInvite.create(
      [{ group: group._id, member: target._id, tokenHash: hashToken(token), createdBy: user.id, createdByMember: actor._id, expiresAt }],
      { session }
    );
    await activity.record(session, {
      group: group._id,
      actorUser: user.id,
      actorMember: actor._id,
      action: "invite_created",
      target: { type: "member", id: target._id },
      involvedMembers: [target._id],
      sequenceAfter: group.ledgerSeq,
    });
    return {};
  });

  // The token is returned once and never stored.
  return { token, path: `/split/invite/${token}`, expiresAt: expiresAt.toISOString() };
};

const revokeInvites = async (user, groupId, memberId) => {
  let revoked = 0;
  await runFinanceTransaction({}, async (session) => {
    const group = await gate(groupId, session);
    const actor = groups.actorIn(group, user.id);
    const target = group.members.id(memberId);
    if (!target) throw new SplitError(404, "NOT_FOUND", "Member not found.");
    assertAllowed(can.manageMember(group, actor, target), group, "Only the owner or an admin can revoke invites.");
    const result = await SplitInvite.updateMany(
      { group: group._id, member: target._id, acceptedAt: null, revokedAt: null },
      { $set: { revokedAt: new Date() } },
      { session }
    );
    revoked = result.modifiedCount;
    if (revoked > 0) {
      await activity.record(session, {
        group: group._id,
        actorUser: user.id,
        actorMember: actor._id,
        action: "invite_revoked",
        target: { type: "member", id: target._id },
        involvedMembers: [target._id],
        sequenceAfter: group.ledgerSeq,
      });
    }
    return {};
  });
  return { revoked };
};

/* ------------------------------------------------------------------ */
/* Preview (public) and accept (signed in)                             */
/* ------------------------------------------------------------------ */

const readToken = (token) => {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) throw inviteNotFound();
  return hashToken(token);
};

/** The open invite, its active group and its still-unlinked placeholder; else 404. */
const loadOpenInvite = async (tokenHash, session = null) => {
  const now = new Date();
  const invite = await SplitInvite.findOne({ tokenHash, ...openInviteFilter(now) }, null, { session }).lean();
  if (!invite) throw inviteNotFound();
  const group = await SplitGroup.findOne({ _id: invite.group, status: "active" }, null, { session });
  if (!group) throw inviteNotFound();
  const member = group.members.id(invite.member);
  if (!member || member.status !== "active" || !isPlaceholder(member)) throw inviteNotFound();
  return { invite, group, member };
};

const previewInvite = async (token) => {
  const { invite, group, member } = await loadOpenInvite(readToken(token));
  const inviter = group.members.id(invite.createdByMember);
  return {
    groupName: group.name,
    groupIcon: group.icon,
    groupColor: group.color,
    inviterName: inviter ? inviter.displayName : null,
    placeholderName: member.displayName,
    expiresAt: new Date(invite.expiresAt).toISOString(),
  };
};

const acceptInvite = async (user, token) => {
  const tokenHash = readToken(token);
  const users = await groups.loadActiveUsers([user.id]);
  const me = users.get(String(user.id));
  if (!me) throw new SplitError(401, "UNAUTHENTICATED", "Authentication required.");

  let groupId = null;
  await runFinanceTransaction({}, async (session) => {
    const { invite } = await loadOpenInvite(tokenHash, session);
    const group = await gate(invite.group, session); // serializes concurrent accepts
    const member = group.members.id(invite.member);
    if (!member || member.status !== "active" || !isPlaceholder(member)) throw inviteNotFound();

    const existing = access.findMemberOfUser(group, user.id);
    if (existing) {
      throw new SplitError(
        409,
        "ALREADY_MEMBER",
        existing.status === "active"
          ? "You are already a member of this group."
          : "You were a member of this group before. Ask an admin to add you back instead.",
        { status: existing.status }
      );
    }

    const now = new Date();
    const consumed = await SplitInvite.updateOne(
      { _id: invite._id, ...openInviteFilter(now) },
      { $set: { acceptedAt: now, acceptedBy: user.id } },
      { session }
    );
    if (consumed.modifiedCount !== 1) throw inviteNotFound();
    await SplitInvite.updateMany(
      { group: group._id, member: member._id, _id: { $ne: invite._id }, acceptedAt: null, revokedAt: null },
      { $set: { revokedAt: now } },
      { session }
    );

    // same member id: every past and future amount follows the person (ADR-006)
    member.user = user.id;
    member.displayName = groups.userDisplayName(me);
    member.email = null;
    await group.save({ session });
    await activity.record(session, {
      group: group._id,
      actorUser: user.id,
      actorMember: member._id,
      action: "member_linked",
      target: { type: "member", id: member._id },
      involvedMembers: [member._id],
      sequenceAfter: group.ledgerSeq,
    });
    groupId = group._id;
    return {};
  });
  return groups.viewFor(groupId, user.id);
};

/**
 * POST /groups/:groupId/members/:memberId/invite/email (financial rules
 * §11.6 "Confirmer is a placeholder"; Phase 6.1). Any active member, on an
 * explicit action, emails a NEW invite link to the placeholder's stored
 * address. Existing links stay valid (a link someone already shared isn't
 * revoked). Limits per placeholder: one email per 24 h and three in total
 * across their invites — counted inside the transaction, serialized by the
 * group gate. The email goes through the outbox; the token rides in the
 * outbox record until it is sent and is then removed from it.
 */
const EMAIL_LIMIT = 3;
const emailInvite = async (user, groupId, memberId) => {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_DAYS * DAY_MS);
  let nextAllowedAt = null;
  let remaining = 0;
  await runFinanceTransaction({}, async (session) => {
    const group = await gate(groupId, session);
    const actor = groups.actorIn(group, user.id);
    const target = group.members.id(memberId);
    if (!target) throw new SplitError(404, "NOT_FOUND", "Member not found.");
    if (target.status !== "active" || !isPlaceholder(target)) throw notEligible("Invites are only for active placeholder members.");
    if (!target.email) throw new SplitError(422, "NO_EMAIL_ON_FILE", "Add an email address for this person first.");
    const sends = (await SplitInvite.find({ group: group._id, member: target._id }, { emailSends: 1 }, { session }).lean()).flatMap((i) => i.emailSends || []);
    if (sends.length >= EMAIL_LIMIT) throw new SplitError(429, "INVITE_EMAIL_LIMIT_REACHED", "This invite has already been emailed 3 times. Share the link instead.");
    const last = sends.reduce((latest, x) => (!latest || x.at > latest ? x.at : latest), null);
    if (last && now.getTime() - new Date(last).getTime() < DAY_MS) {
      throw new SplitError(429, "INVITE_EMAIL_TOO_SOON", "An invite email was already sent today.", { nextAllowedAt: new Date(new Date(last).getTime() + DAY_MS).toISOString() });
    }
    await SplitInvite.create(
      [{ group: group._id, member: target._id, tokenHash: hashToken(token), createdBy: user.id, createdByMember: actor._id, expiresAt, emailSends: [{ byMember: actor._id, at: now }] }],
      { session }
    );
    await activity.record(session, {
      group: group._id,
      actorUser: user.id,
      actorMember: actor._id,
      action: "invite_emailed",
      target: { type: "member", id: target._id },
      involvedMembers: [target._id],
      sequenceAfter: group.ledgerSeq,
    });
    await require("./outbox.service").enqueue(session, { type: "email", group: group._id, payload: { kind: "invite", group: group._id, member: target._id, byMember: actor._id, token } });
    remaining = EMAIL_LIMIT - sends.length - 1;
    nextAllowedAt = remaining > 0 ? new Date(now.getTime() + DAY_MS).toISOString() : null;
    return {};
  });
  // queued: the outbox worker sends it (when enabled)
  return { queued: true, nextAllowedAt, remaining };
};

module.exports = { emailInvite, createInvite, revokeInvites, previewInvite, acceptInvite, hashToken, TOKEN_PATTERN };
