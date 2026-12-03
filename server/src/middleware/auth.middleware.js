const { verifyAccessToken } = require("../utils/jwt");
const { findActiveUser } = require("../utils/accountStatus");

const bearerToken = (req) => {
  const authHeader = req.headers.authorization;
  return authHeader?.startsWith("Bearer ")
    ? authHeader.split(" ")[1]
    : null;
};

/**
 * Verified token AND an account that still exists and is active.
 * Role and email come from the database, so blocking an account or
 * changing a role takes effect immediately, not when the token expires.
 * Returns req.user-shaped data, or null.
 */
const resolveUser = async (token) => {
  let decoded;
  try {
    decoded = verifyAccessToken(token);
  } catch {
    return null;
  }

  const user = await findActiveUser(decoded?.id);
  if (!user) return null;

  return {
    id: String(user._id),
    email: user.email,
    role: user.role,
  };
};

/**
 * Authenticate User
 */
const authenticate = async (req, res, next) => {
  const token = bearerToken(req);

  if (!token) {
    return res.status(401).json({
      success: false,
      message: "Authentication required.",
    });
  }

  try {
    const user = await resolveUser(token);

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired access token.",
      });
    }

    req.user = user;
    return next();
  } catch (error) {
    return next(error);
  }
};

/**
 * Authorize Roles
 */
const authorize =
  (...roles) =>
  (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

if (!roles.includes(req.user.role)) {
  return res.status(403).json({
    success: false,
    message: "You are not authorized to perform this action.",
  });
}

    next();
  };

  /**
 * Optional Authentication
 *
 * Allows both authenticated and
 * unauthenticated users.
 *
 * Useful for:
 * - Public endpoints
 * - Dashboard previews
 * - Shared pages
 */
const optionalAuthenticate = async (req, res, next) => {
  const token = bearerToken(req);
  if (!token) return next();

  try {
    const user = await resolveUser(token);
    if (user) req.user = user;
    return next();
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  resolveUser,
  authenticate,
  authorize,
  optionalAuthenticate,
};