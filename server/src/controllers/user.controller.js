const userService = require("../services/user.service");

/**
 * Search users to share with
 * GET /api/v1/users/search?q=
 */
const searchUsers = async (req, res, next) => {
  try {
    const users = await userService.searchUsers(
      req.user.id,
      req.query.q
    );

    res.status(200).json({
      success: true,
      count: users.length,
      data: users,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get current user's profile
 */
const getProfile = async (req, res, next) => {
  try {
    const user = await userService.getProfile(req.user.id);

    res.status(200).json({
      success: true,
      data: user,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Update current user's profile
 */
const updateProfile = async (req, res, next) => {
  try {
    const user = await userService.updateProfile(
      req.user.id,
      req.body
    );

    res.status(200).json({
      success: true,
      message: "Profile updated successfully",
      data: user,
    });
  } catch (error) {
    next(error);
  }
};


const changePassword = async (
  req,
  res,
  next
) => {
  try {
    const {
      currentPassword,
      newPassword,
    } = req.body;

    const result =
      await userService.changePassword(
        req.user._id,
        currentPassword,
        newPassword
      );

    res.status(200).json({
      success: true,
      message: result.message,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  searchUsers,
  getProfile,
  updateProfile,
  changePassword,
};