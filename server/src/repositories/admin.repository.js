const User = require("../models/User");


const getUsers = () =>
  User.find({})
    .select(
      "-password -resetPasswordToken -resetPasswordExpires"
    )
    .sort({
      createdAt: -1,
    });

const getUserById = (userId) =>
  User.findById(userId).select(
    "-password -resetPasswordToken -resetPasswordExpires"
  );

  const getTotalUsers = () => User.countDocuments();

const getActiveUsers = () =>
  User.countDocuments({
    status: "active",
  });

const getBlockedUsers = () =>
  User.countDocuments({
    status: "blocked",
  });

const getAdminUsers = () =>
  User.countDocuments({
    role: "admin",
  });

module.exports = {
  getUsers,
  getUserById,
  getTotalUsers,
  getActiveUsers,
  getBlockedUsers,
  getAdminUsers,
};