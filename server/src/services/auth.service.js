const bcrypt = require("bcryptjs");
const crypto = require("crypto");

const {
  findByEmail,
  createUser,
  findById,
  updateResetPasswordToken,
  findByResetPasswordToken,
  // clearResetPasswordToken,
  updatePassword,
} = require("../repositories/user.repository");

const {
  createSession,
  findByCurrentOrPreviousHash,
  rotateRefreshToken,
  revokeSession,
  revokeAllUserSessions,
  deleteExpiredSessions,
} = require("../repositories/session.repository");

const {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  getRefreshTokenExpiry,
} = require("../utils/jwt");

const sendMail = require("../config/mail");

const INVALID_CREDENTIALS =
  "Invalid email or password.";
const INVALID_REFRESH_TOKEN =
  "Invalid or expired refresh token.";
const USER_NOT_FOUND =
  "User not found.";
const USER_ALREADY_EXISTS = "User already exists.";
const SESSION_NOT_FOUND = "Session not found.";
const INVALID_SESSION = "Invalid session.";
const INVALID_RESET_TOKEN = "Invalid or expired reset token.";
const ACCOUNT_DISABLED =
  "This account is disabled. Contact support if you think this is a mistake.";

const { isActiveAccount } = require("../utils/accountStatus");

/**
 * A rotated-out refresh token is still accepted this long, for another
 * tab (or a retried request) refreshing at the same moment. It then only
 * yields an access token: no new refresh token, no second rotation.
 */
const REFRESH_GRACE_MS = 30 * 1000;

const authError = (status, message) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

/**
 * Hash refresh token before storing
 */
const hashRefreshToken = (refreshToken) => {
  return crypto
    .createHash("sha256")
    .update(refreshToken)
    .digest("hex");
};

/**
 * Remove sensitive fields
 */
const sanitizeUser = (user) => {
  return {
    _id: user._id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    role: user.role,
    avatar: user.avatar,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
};

/**
 * Generate authentication tokens
 */
const generateAuthTokens = async (
  user,
  userAgent = "",
  ipAddress = ""
) => {
  const payload = {
    id: user._id,
    email: user.email,
    role: user.role,
  };

  const accessToken =
    generateAccessToken(payload);

  const refreshToken =
    generateRefreshToken(payload);

  const refreshTokenHash =
    hashRefreshToken(refreshToken);

  const expiresAt =
    getRefreshTokenExpiry();

  await createSession({
    user: user._id,
    refreshTokenHash,
    expiresAt,
    userAgent,
    ipAddress,
  });

  return {
    accessToken,
    refreshToken,
  };
};

/**
 * Register User
 */
const registerUser = async ({
  firstName,
  lastName,
  email,
  password,
  userAgent = "",
  ipAddress = "",
}) => {
  email = email.trim().toLowerCase();

  const existingUser = await findByEmail(email);

  if (existingUser) {
    throw authError(409, USER_ALREADY_EXISTS);
  }

  const hashedPassword = await bcrypt.hash(
    password,
    10
  );

  const user = await createUser({
    firstName,
    lastName,
    email,
    password: hashedPassword,
  });

  const { accessToken, refreshToken } =
    await generateAuthTokens(user, userAgent, ipAddress);

  return {
    user: sanitizeUser(user),
    accessToken,
    refreshToken,
  };
};

/**
 * Login User
 */
const loginUser = async ({
  email,
  password,
  userAgent = "",
  ipAddress = "",
}) => {
  email = email.trim().toLowerCase();

  const user = await findByEmail(email);

  if (!user) {
    throw authError(401, INVALID_CREDENTIALS);
  }

  const isPasswordValid =
    await bcrypt.compare(
      password,
      user.password
    );

  if (!isPasswordValid) {
    throw authError(401, INVALID_CREDENTIALS);
  }

  // Checked after the password, so this reveals nothing to someone
  // who doesn't know it
  if (!isActiveAccount(user)) {
    throw authError(403, ACCOUNT_DISABLED);
  }

  const { accessToken, refreshToken } =
    await generateAuthTokens(
      user,
      userAgent,
      ipAddress
    );

  return {
    user: sanitizeUser(user),
    accessToken,
    refreshToken,
  };
};

/**
 * Refresh failures are authentication failures (401), never server
 * errors: the client treats them as "signed out".
 */
const refreshError = (message) => {
  const error = new Error(message);
  error.status = 401;
  return error;
};

/**
 * Refresh Access Token
 */
const refreshAccessToken = async (
  refreshToken,
  userAgent = "",
  ipAddress = ""
) => {
  if (!refreshToken) {
    throw refreshError(INVALID_REFRESH_TOKEN);
  }

  let payload;

  try {
    payload = verifyRefreshToken(refreshToken);
  } catch (error) {
    throw refreshError(INVALID_REFRESH_TOKEN);
  }

  const refreshTokenHash =
    hashRefreshToken(refreshToken);

  const session =
    await findByCurrentOrPreviousHash(
      refreshTokenHash
    );

  // session.user is null when the account was deleted
  if (!session || !session.user) {
    throw refreshError(SESSION_NOT_FOUND);
  }

  if (String(session.user._id) !== String(payload.id)) {
    throw refreshError(INVALID_SESSION);
  }

  // Disabled accounts lose their sessions
  if (!isActiveAccount(session.user)) {
    await revokeSession(session._id);
    throw refreshError(ACCOUNT_DISABLED);
  }

  const tokenPayload = {
    id: session.user._id,
    email: session.user.email,
    role: session.user.role,
  };

  /**
   * Current token: rotate (compare-and-swap, so only one of two
   * simultaneous refreshes rotates; the other falls through to the
   * grace path below).
   */
  if (session.refreshTokenHash === refreshTokenHash) {
    const newRefreshToken =
      generateRefreshToken(tokenPayload);

    const rotated = await rotateRefreshToken(
      session._id,
      refreshTokenHash,
      hashRefreshToken(newRefreshToken),
      getRefreshTokenExpiry()
    );

    if (rotated) {
      return {
        accessToken: generateAccessToken(tokenPayload),
        refreshToken: newRefreshToken,
        user: sanitizeUser(session.user),
      };
    }
  }

  /**
   * Previous token (or we just lost the rotation race). Within the
   * grace period: another tab refreshed at the same moment; give an
   * access token and keep the cookie the other response set.
   * After it: a copied token is being replayed; end the session.
   */
  const latest = await findByCurrentOrPreviousHash(refreshTokenHash);

  if (
    latest &&
    latest.previousRefreshTokenHash === refreshTokenHash &&
    latest.rotatedAt &&
    Date.now() - latest.rotatedAt.getTime() <= REFRESH_GRACE_MS
  ) {
    return {
      accessToken: generateAccessToken(tokenPayload),
      refreshToken: null,
      user: sanitizeUser(session.user),
    };
  }

  // Only a token we can still identify as this session's previous one
  // proves replay; a token rotated away twice is simply rejected
  if (latest && latest.previousRefreshTokenHash === refreshTokenHash) {
    await revokeSession(latest._id);
  }

  throw refreshError(INVALID_REFRESH_TOKEN);
};

/**
 * Logout Current Device
 */
const logoutUser = async (refreshToken) => {
  if (!refreshToken) {
    return;
  }

  try {
    const refreshTokenHash =
      hashRefreshToken(refreshToken);

    // The previous token too: another tab may have just rotated it
    const session =
      await findByCurrentOrPreviousHash(
        refreshTokenHash
      );

    if (!session) {
      return;
    }

    await revokeSession(session._id);
  } catch (error) {
    // Ignore logout errors
    return;
  }
};

/**
 * Logout All Devices
 */
const logoutAllDevices = async (
  userId
) => {
  const user = await findById(userId);

  if (!user) {
    throw new Error(USER_NOT_FOUND);
  }

  await revokeAllUserSessions(userId);

  return {
    success: true,
    message:
      "Logged out from all devices successfully.",
  };
};

/**
 * Forgot Password
 */
const forgotPassword = async (email) => {
  email = email.trim().toLowerCase();

  const user = await findByEmail(email);

  if (!user) {
    throw new Error(USER_NOT_FOUND);
  }

  const resetToken = crypto
    .randomBytes(32)
    .toString("hex");

  const resetPasswordToken = crypto
    .createHash("sha256")
    .update(resetToken)
    .digest("hex");

  const resetPasswordExpires =
    new Date(Date.now() + 15 * 60 * 1000);

  await updateResetPasswordToken(
    user._id,
    resetPasswordToken,
    resetPasswordExpires
  );

  const resetUrl = `${process.env.CLIENT_URL}/reset-password/${resetToken}`;

  const html = `
    <div style="font-family: Arial, Helvetica, sans-serif; line-height:1.6">
      <h2>Reset Password</h2>

      <p>Hello ${user.firstName},</p>

      <p>You requested to reset your password.</p>

      <p>
        Click the link below to continue:
      </p>

      <p>
        <a href="${resetUrl}">
          Reset Password
        </a>
      </p>

      <p>
        This link will expire in
        <strong>15 minutes</strong>.
      </p>

      <p>
        If you didn't request this,
        please ignore this email.
      </p>
    </div>
  `;

  await sendMail({
    to: user.email,
    subject: "Reset Password",
    html,
  });

  return {
    success: true,
    message:
      "Password reset email sent successfully.",
  };
};

/**
 * Reset Password
 */
const resetPassword = async (
  resetToken,
  newPassword
) => {
  const resetPasswordToken = crypto
    .createHash("sha256")
    .update(resetToken)
    .digest("hex");

  const user =
    await findByResetPasswordToken(
      resetPasswordToken
    );

  if (!user) {
    throw new Error(INVALID_RESET_TOKEN);
  }

  const hashedPassword =
    await bcrypt.hash(newPassword, 10);

  await updatePassword(
    user._id,
    hashedPassword
  );

  /**
   * Security:
   * Password changed means every device
   * should login again.
   */
  await revokeAllUserSessions(user._id);

  return {
    success: true,
    message:
      "Password reset successfully.",
  };
};

/**
 * Get Current User
 */
const getCurrentUser = async (
  userId
) => {
  const user = await findById(userId);

  if (!user) {
    throw new Error(USER_NOT_FOUND);
  }

  return sanitizeUser(user);
};

/**
 * Cleanup Expired Sessions
 *
 * Can be called:
 * - Server startup
 * - Cron Job
 * - Scheduled Task
 */
const cleanupExpiredSessions = async () => {
  await deleteExpiredSessions();
};


module.exports = {
  registerUser,

  loginUser,

  refreshAccessToken,

  logoutUser,

  logoutAllDevices,

  forgotPassword,

  resetPassword,

  getCurrentUser,

  cleanupExpiredSessions,

};