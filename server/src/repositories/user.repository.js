const mongoose = require("mongoose");
const User = require("../models/User");

const findByEmail = (email) => {
  return User.findOne({ email });
};

const createUser = (userData) => {
  return User.create(userData);
};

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
  return await User.findByIdAndUpdate(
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
const findByResetPasswordToken = async (resetPasswordToken) => {
  return await User.findOne({
    resetPasswordToken,
    resetPasswordExpires: {
      $gt: new Date(),
    },
  });
};

/**
 * Clear reset password token
 */
const clearResetPasswordToken = async (userId) => {
  return await User.findByIdAndUpdate(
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
 * Update user password and clear reset token
 */
const updatePassword = async (userId, hashedPassword) => {
  return await User.findByIdAndUpdate(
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

module.exports = {
  findByEmail,
  createUser,
  findById,
  findByIdWithPassword,
  getProfile,
  updateProfile,
  updateResetPasswordToken,
  findByResetPasswordToken,
  clearResetPasswordToken,
  updatePassword,
};