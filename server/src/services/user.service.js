const bcrypt = require("bcryptjs");
const userRepository = require("../repositories/user.repository");
const { generateAccessToken } = require("../utils/jwt");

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
    throw new Error(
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

module.exports = {
  registerUser,
  loginUser,
  getProfile,
  updateProfile,
  changePassword,
};