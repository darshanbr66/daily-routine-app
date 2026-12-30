const auditRepository = require("../../repositories/adminAudit.repository");

/** Saves one record; pass the session of the change it describes. */
const record = (entry, session) => auditRepository.create(entry, session);

const person = (user) =>
  user
    ? {
        id: String(user._id),
        name: [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email,
        email: user.email,
      }
    : null;

const list = async (query) => {
  const { records, total } = await auditRepository.list(query);
  return {
    total,
    records: records.map((entry) => ({
      id: String(entry._id),
      action: entry.action,
      actor: person(entry.actor),
      user: person(entry.user),
      targetType: entry.targetType,
      targetId: String(entry.targetId),
      targetName: entry.targetName,
      before: entry.before,
      after: entry.after,
      reason: entry.reason,
      createdAt: entry.createdAt,
    })),
  };
};

module.exports = { record, list, person };
