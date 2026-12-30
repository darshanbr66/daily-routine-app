const User = require("../models/User");
const EmailPreference = require("../models/EmailPreference");
const { escapeRegex } = require("./adminContent.repository");

/** Everything an administrator may see of an account; nothing else is read. */
const LIST_FIELDS = "firstName lastName email role status createdAt";
const DETAIL_FIELDS =
  "firstName lastName email avatar role status statusReason statusChangedAt isEmailVerified createdAt updatedAt";

const SORTS = {
  newest: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  name: { firstName: 1, lastName: 1, _id: 1 },
  email: { email: 1 },
};

const matching = ({ search, role, status }) => {
  const query = {
    ...(role ? { role } : {}),
    ...(status ? { status } : {}),
  };
  if (search) {
    // Every word must be in the first or last name ("raj ku" → Rajesh Kumar)
    const words = search.split(/\s+/).map((word) => new RegExp(escapeRegex(word), "i"));
    query.$or = [
      { $and: words.map((word) => ({ $or: [{ firstName: word }, { lastName: word }] })) },
      { email: new RegExp(escapeRegex(search), "i") },
    ];
  }
  return query;
};

const listUsers = async ({ page, limit, sort, ...filters }) => {
  const query = matching(filters);
  const [items, total] = await Promise.all([
    User.find(query)
      .select(LIST_FIELDS)
      .sort(SORTS[sort])
      // Names in alphabetical order, whatever their case
      .collation({ locale: "en", strength: 2 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    User.countDocuments(query),
  ]);
  return { items, total };
};

const getUserById = (userId) => User.findById(userId).select(DETAIL_FIELDS).lean();

/** Consent, and why nothing is sent in spite of it. */
const getEmailConsent = async (userId) => {
  const preference = await EmailPreference.findOne({ user: userId })
    .select("productUpdates suppressedReason")
    .lean();
  return {
    productUpdates: preference?.productUpdates ?? false,
    emailSuppressed: preference?.suppressedReason ?? null,
  };
};

const userExists = async (userId) => Boolean(await User.exists({ _id: userId }));

/** For checks and changes: who they are, their role and status. */
const getAccount = (userId, session = null) =>
  User.findById(userId).select("email role status").session(session).lean();

const getAccounts = (userIds) =>
  User.find({ _id: { $in: userIds } }).select("firstName lastName email").lean();

const updateAccount = (userId, changes, session) =>
  User.findByIdAndUpdate(
    userId,
    { $set: changes },
    { returnDocument: "after", runValidators: true, session }
  )
    .select(DETAIL_FIELDS)
    .lean();

const countActiveAdmins = (session) =>
  User.countDocuments({ role: "admin", status: "active" }).session(session);

const countUsers = (query = {}) => User.countDocuments(query);

const countRegistered = (from, to) =>
  User.countDocuments({ createdAt: { $gte: from, $lt: to } });

module.exports = {
  listUsers,
  getUserById,
  getEmailConsent,
  userExists,
  getAccount,
  getAccounts,
  updateAccount,
  countActiveAdmins,
  countUsers,
  countRegistered,
};
