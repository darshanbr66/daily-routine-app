const bcrypt = require("bcryptjs");
const userRepository = require("../repositories/user.repository");
const { generateAccessToken } = require("../utils/jwt");
const { checkNewPassword } = require("../validators/auth.validator");

const badRequest = (message) =>
  Object.assign(new Error(message), { status: 400 });

const registerUser = async (userData) => {
  const existingUser = await userRepository.findByEmail(userData.email);

  if (existingUser) {
    throw new Error("Email already registered");
  }

  const hashedPassword = await bcrypt.hash(userData.password, 12);

  const user = await userRepository.createUser({
    ...userData,
    password: hashedPassword,
  });

  return user;
};

const loginUser = async ({ email, password }) => {
  const user = await userRepository.findByEmail(email);

  if (!user) {
    throw new Error("Invalid email or password");
  }

  const isMatch = await bcrypt.compare(password, user.password);

  if (!isMatch) {
    throw new Error("Invalid email or password");
  }

  const accessToken = generateAccessToken({
    id: user._id,
    email: user.email,
    role: user.role,
  });

  return {
    user,
    accessToken,
  };
};

/**
 * Get current user's profile
 */
const getProfile = async (userId) => {
  const user = await userRepository.getProfile(userId);

  if (!user) {
    throw new Error("User not found");
  }

  return user;
};

/**
 * Update current user's profile
 */
const updateProfile = async (userId, profileData) => {
  const allowedFields = [
    "firstName",
    "lastName",
  ];

  const updates = {};

  allowedFields.forEach((field) => {
    if (profileData[field] !== undefined) {
      updates[field] = profileData[field];
    }
  });

  const updatedUser = await userRepository.updateProfile(
    userId,
    updates
  );

  if (!updatedUser) {
    throw new Error("User not found");
  }

  return updatedUser;
};

const changePassword = async (
  userId,
  currentPassword,
  newPassword
) => {
  if (typeof currentPassword !== "string" || !currentPassword) {
    throw badRequest("Enter your current password.");
  }
  checkNewPassword(newPassword);

  const user =
    await userRepository.findByIdWithPassword(
      userId
    );

  if (!user) {
    throw new Error("User not found");
  }

  const isPasswordValid =
    await bcrypt.compare(
      currentPassword,
      user.password
    );

  if (!isPasswordValid) {
    throw badRequest(
      "Current password is incorrect"
    );
  }

  const hashedPassword =
    await bcrypt.hash(newPassword, 10);

  await userRepository.updatePassword(
    userId,
    hashedPassword
  );

  return {
    message: "Password updated successfully",
  };
};

const USER_SEARCH_MIN_LENGTH = 2;
const USER_SEARCH_MAX_LENGTH = 100;
const USER_SEARCH_LIMIT = 8;

/**
 * Search registered users (for share recipients).
 * Only id, name, email and avatar are returned.
 */
const searchUsers = async (currentUserId, rawTerm) => {
  const term = typeof rawTerm === "string" ? rawTerm.trim() : "";

  if (term.length > USER_SEARCH_MAX_LENGTH) {
    const error = new Error("Search term is too long.");
    error.status = 400;
    throw error;
  }

  if (term.length < USER_SEARCH_MIN_LENGTH) {
    return [];
  }

  const users = await userRepository.searchUsers({
    term,
    excludeId: currentUserId,
    limit: USER_SEARCH_LIMIT,
  });

  return users.map((user) => ({
    id: String(user._id),
    name:
      [user.firstName, user.lastName].filter(Boolean).join(" ") ||
      user.email,
    email: user.email,
    avatar: user.avatar || "",
  }));
};

module.exports = {
  searchUsers,
  registerUser,
  loginUser,
  getProfile,
  updateProfile,
  changePassword,
};