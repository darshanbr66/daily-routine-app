const User = require("../models/User");

/**
 * Find user by email
 */
const findByEmail = (email) => {
  return User.findOne({ email });
};

/**
 * Create new user
 */
const createUser = (userData) => {
  return User.create(userData);
};

/**
 * Find user by ID
 */
const findById = (id) => {
  return User.findById(id);
};

/**
 * Get user profile
 */
const getProfile = async (userId) => {
  return await User.findById(userId).select(
    "-password -resetPasswordToken -resetPasswordExpires"
  );
};

/**
 * Update user profile
 */
const updateProfile = async (
  userId,
  profileData
) => {
  return await User.findByIdAndUpdate(
    userId,
    profileData,
    {
      new: true,
      runValidators: true,
    }
  ).select(
    "-password -resetPasswordToken -resetPasswordExpires"
  );
};

const findByIdWithPassword = async (userId) => {
  return User.findById(userId);
};

/**
 * Save reset password token and expiry
 */
const updateResetPasswordToken = async (
  userId,
  resetPasswordToken,
  resetPasswordExpires
) => {
  return User.findByIdAndUpdate(
    userId,
    {
      resetPasswordToken,
      resetPasswordExpires,
    },
    {
      new: true,
    }
  );
};

/**
 * Find user by reset password token
 */
const findByResetPasswordToken = async (
  resetPasswordToken
) => {
  return User.findOne({
    resetPasswordToken,
    resetPasswordExpires: {
      $gt: new Date(),
    },
  });
};

/**
 * Clear reset password token
 */
const clearResetPasswordToken = async (
  userId
) => {
  return User.findByIdAndUpdate(
    userId,
    {
      resetPasswordToken: null,
      resetPasswordExpires: null,
    },
    {
      new: true,
    }
  );
};

/**
 * Clear a reset token only if it is still the given one (an email that
 * failed to send must not cancel a newer request's token)
 */
const clearResetPasswordTokenIfMatches = async (
  userId,
  resetPasswordToken
) => {
  return User.updateOne(
    { _id: userId, resetPasswordToken },
    { resetPasswordToken: null, resetPasswordExpires: null }
  );
};

/**
 * Use a reset token: set the new password and clear the token in one
 * conditional update, so a link works once even if submitted twice at
 * the same time. Returns the user, or null if the token is not (or no
 * longer) valid.
 */
const consumeResetPasswordToken = async (
  resetPasswordToken,
  hashedPassword
) => {
  return User.findOneAndUpdate(
    {
      resetPasswordToken,
      resetPasswordExpires: { $gt: new Date() },
    },
    {
      password: hashedPassword,
      resetPasswordToken: null,
      resetPasswordExpires: null,
    },
    { returnDocument: "after" }
  );
};

/**
 * Update user password
 */
const updatePassword = async (
  userId,
  hashedPassword
) => {
  return User.findByIdAndUpdate(
    userId,
    {
      password: hashedPassword,
      resetPasswordToken: null,
      resetPasswordExpires: null,
    },
    {
      new: true,
    }
  );
};

const escapeRegex = (value) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Find active users by name, email or id, for picking share recipients.
 * Returns only the fields needed to show a suggestion.
 */
const searchUsers = ({ term, excludeId, limit }) => {
  const words = term.split(/\s+/).filter(Boolean).slice(0, 4);

  const clauses = [
    // Every word must match the first or last name ("raj ku" -> Rajesh Kumar)
    {
      $and: words.map((word) => {
        const re = new RegExp(escapeRegex(word), "i");
        return { $or: [{ firstName: re }, { lastName: re }] };
      }),
    },
    { email: new RegExp(escapeRegex(term), "i") },
  ];

  if (/^[a-f0-9]{24}$/i.test(term)) {
    clauses.push({ _id: term });
  } else if (/^[a-f0-9]{6,23}$/i.test(term)) {
    // Partial user id
    clauses.push({
      $expr: {
        $regexMatch: {
          input: { $toString: "$_id" },
          regex: term,
          options: "i",
        },
      },
    });
  }

  return User.find({
    $or: clauses,
    _id: { $ne: excludeId },
    status: { $nin: ["inactive", "blocked"] },
  })
    .select("firstName lastName email avatar")
    .sort({ firstName: 1, lastName: 1 })
    .limit(limit)
    .lean();
};

module.exports = {
  searchUsers,
  findByEmail,
  createUser,
  findById,
  findByIdWithPassword,
  getProfile,
  updateProfile,
  updateResetPasswordToken,
  findByResetPasswordToken,
  clearResetPasswordToken,
  clearResetPasswordTokenIfMatches,
  consumeResetPasswordToken,
  updatePassword,
};