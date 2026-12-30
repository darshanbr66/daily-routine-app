const adminRepository = require("../../repositories/admin.repository");
const sessionRepository = require("../../repositories/session.repository");
const audit = require("./audit");
const { lockAdmins } = require("./lock");
const { runTransaction } = require("./transaction");

const failure = (status, message) => Object.assign(new Error(message), { status });

const isActiveAdmin = (user) => user?.role === "admin" && user.status === "active";

/**
 * Changes one account's role or status, ends its sessions and records it,
 * all or nothing. Access tokens it still holds stop working at once: every
 * request reads the account from the database (auth.middleware.js).
 */
const changeAccount = async (actorId, userId, { field, value, reason = "" }) =>
  runTransaction(async (session) => {
    await lockAdmins(session);

    // Read again under the lock: another administrator may just have
    // demoted or blocked the one who is asking
    const actor = await adminRepository.getAccount(actorId, session);
    if (!isActiveAdmin(actor)) throw failure(403, "Access denied");
    if (String(actorId) === String(userId)) {
      throw failure(409, "You can't change your own role or status.");
    }

    const user = await adminRepository.getAccount(userId, session);
    if (!user) throw failure(404, "User not found.");
    if (user[field] === value) {
      throw failure(409, `This account's ${field} is already "${value}".`);
    }

    const changed = await adminRepository.updateAccount(
      userId,
      field === "status"
        ? { status: value, statusReason: reason, statusChangedAt: new Date() }
        : { role: value },
      session
    );
    // Holds already, as the actor stays one; checked so that it always will
    if ((await adminRepository.countActiveAdmins(session)) === 0) {
      throw failure(409, "At least one active administrator must remain.");
    }

    await sessionRepository.revokeAllUserSessions(userId, session);
    await audit.record(
      {
        actor: actorId,
        action: `user.${field}`,
        targetType: "user",
        targetId: userId,
        user: userId,
        before: user[field],
        after: value,
        reason,
      },
      session
    );
    return changed;
  });

const changeStatus = (actorId, userId, { status, reason }) =>
  changeAccount(actorId, userId, { field: "status", value: status, reason });

const changeRole = (actorId, userId, { role }) =>
  changeAccount(actorId, userId, { field: "role", value: role });

const recordRevocation = (actorId, userId, count, session) =>
  audit.record(
    {
      actor: actorId,
      action: "user.sessions_revoked",
      targetType: "user",
      targetId: userId,
      user: userId,
      after: `${count} ${count === 1 ? "session" : "sessions"}`,
    },
    session
  );

const revokeSessions = (actorId, userId) =>
  runTransaction(async (session) => {
    const { modifiedCount } = await sessionRepository.revokeAllUserSessions(userId, session);
    if (modifiedCount > 0) await recordRevocation(actorId, userId, modifiedCount, session);
    return modifiedCount;
  });

const revokeSession = (actorId, userId, sessionId) =>
  runTransaction(async (session) => {
    const revoked = await sessionRepository.revokeUserSession(userId, sessionId, session);
    if (!revoked) throw failure(404, "This session has already ended.");
    await recordRevocation(actorId, userId, 1, session);
  });

module.exports = { changeStatus, changeRole, revokeSessions, revokeSession };
