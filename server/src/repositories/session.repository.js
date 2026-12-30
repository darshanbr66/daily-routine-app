const UserSession = require("../models/UserSession");

/**
 * Create a new user session
 */
const createSession = (sessionData) => {
  return UserSession.create(sessionData);
};

/**
 * Find active session by refresh token hash
 */
const findByRefreshTokenHash = (
  refreshTokenHash
) => {
  return UserSession.findOne({
    refreshTokenHash,
    isRevoked: false,
    expiresAt: {
      $gt: new Date(),
    },
  }).populate("user");
};

/**
 * Find an active session by its current or previous refresh token hash
 */
const findByCurrentOrPreviousHash = (refreshTokenHash) => {
  return UserSession.findOne({
    $or: [
      { refreshTokenHash },
      { previousRefreshTokenHash: refreshTokenHash },
    ],
    isRevoked: false,
    expiresAt: {
      $gt: new Date(),
    },
  }).populate("user");
};

/**
 * Rotate atomically: only succeeds if the session still has the token
 * that was presented (compare-and-swap), so two simultaneous refreshes
 * can't both rotate it.
 */
const rotateRefreshToken = (
  sessionId,
  currentHash,
  newHash,
  expiresAt
) => {
  return UserSession.findOneAndUpdate(
    {
      _id: sessionId,
      refreshTokenHash: currentHash,
      isRevoked: false,
    },
    {
      $set: {
        refreshTokenHash: newHash,
        previousRefreshTokenHash: currentHash,
        rotatedAt: new Date(),
        expiresAt,
      },
    },
    { returnDocument: "after" }
  );
};

/**
 * Find session by ID
 */
const findById = (id) => {
  return UserSession.findById(id).populate("user");
};

/**
 * Update refresh token (Rotation)
 */
const updateRefreshToken = (
  sessionId,
  refreshTokenHash,
  expiresAt
) => {
  return UserSession.findByIdAndUpdate(
    sessionId,
    {
      refreshTokenHash,
      expiresAt,
    },
    {
      new: true,
    }
  );
};

/**
 * Revoke current session
 */
const revokeSession = (id) => {
  return UserSession.findByIdAndUpdate(
    id,
    {
      isRevoked: true,
    },
    {
      new: true,
    }
  );
};

/**
 * Revoke every session of a user
 */
const revokeAllUserSessions = (
  userId,
  session = null
) => {
  return UserSession.updateMany(
    {
      user: userId,
      isRevoked: false,
    },
    {
      isRevoked: true,
    },
    { session }
  );
};

/**
 * Sessions a user is signed in with, without their tokens
 */
const findActiveByUser = (userId) => {
  return UserSession.find({
    user: userId,
    isRevoked: false,
    expiresAt: {
      $gt: new Date(),
    },
  })
    .select("userAgent createdAt rotatedAt expiresAt")
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
};

/**
 * Revoke one session, only if it is this user's and still active
 */
const revokeUserSession = async (userId, sessionId, session = null) => {
  const { modifiedCount } = await UserSession.updateOne(
    { _id: sessionId, user: userId, isRevoked: false },
    { isRevoked: true },
    { session }
  );
  return modifiedCount === 1;
};

/**
 * Delete expired sessions
 */
const deleteExpiredSessions = () => {
  return UserSession.deleteMany({
    expiresAt: {
      $lt: new Date(),
    },
  });
};

module.exports = {
  createSession,
  findByRefreshTokenHash,
  findByCurrentOrPreviousHash,
  rotateRefreshToken,
  findById,
  updateRefreshToken,
  revokeSession,
  revokeAllUserSessions,
  findActiveByUser,
  revokeUserSession,
  deleteExpiredSessions,
};