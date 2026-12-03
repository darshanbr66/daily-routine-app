const mongoose = require("mongoose");

const User = require("../models/User");

/**
 * Accounts with these statuses can't sign in, refresh a session or use
 * an access token they still hold.
 */
const INACTIVE_STATUSES = ["inactive", "blocked"];

const isActiveAccount = (user) =>
  Boolean(user) && !INACTIVE_STATUSES.includes(user.status);

/**
 * The account behind a verified token, if it still exists and is active.
 * Returns { _id, email, role, status } or null.
 */
const findActiveUser = async (userId) => {
  if (!userId || !mongoose.isValidObjectId(String(userId))) return null;

  const user = await User.findById(userId)
    .select("email role status")
    .lean();

  return isActiveAccount(user) ? user : null;
};

module.exports = {
  INACTIVE_STATUSES,
  isActiveAccount,
  findActiveUser,
};
