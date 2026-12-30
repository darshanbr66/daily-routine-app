const AdminAuditLog = require("../models/AdminAuditLog");

const PERSON = "firstName lastName email";

const create = async (record, session) => {
  await AdminAuditLog.create([record], { session });
};

const list = async ({ page, limit, action, actor, user, from, to }) => {
  const query = {
    ...(action ? { action } : {}),
    ...(actor ? { actor } : {}),
    ...(user ? { user } : {}),
    ...(from || to
      ? { createdAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } }
      : {}),
  };
  const [records, total] = await Promise.all([
    AdminAuditLog.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("actor", PERSON)
      .populate("user", PERSON)
      .lean(),
    AdminAuditLog.countDocuments(query),
  ]);
  return { records, total };
};

module.exports = { create, list };
