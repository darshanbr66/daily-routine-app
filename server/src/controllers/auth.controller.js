const {
  registerUser,
  loginUser,
  refreshAccessToken,
  logoutUser,
  logoutAllDevices,
  forgotPassword,
  resetPassword,
  getCurrentUser,
} = require("../services/auth.service");

/**
 * Cookie Configuration
 */
const isProduction = process.env.NODE_ENV === "production";

/**
 * SameSite for the refresh cookie. Default: "none" in production (the
 * client calls the API cross-site) and "lax" elsewhere. Once the client
 * reaches the API through its own origin (the Vercel /api rewrite),
 * COOKIE_SAMESITE=lax is stricter and still works. "none" is refused
 * without Secure, which browsers would reject anyway.
 */
const SAME_SITE_VALUES = new Set(["lax", "strict", "none"]);

const resolveSameSite = () => {
  const fallback = isProduction ? "none" : "lax";
  const configured = (process.env.COOKIE_SAMESITE || "").trim().toLowerCase();

  if (!configured) return fallback;

  if (!SAME_SITE_VALUES.has(configured) || (configured === "none" && !isProduction)) {
    console.warn(
      `[auth] Ignoring COOKIE_SAMESITE="${configured}"; using "${fallback}".`
    );
    return fallback;
  }

  return configured;
};

const refreshCookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: resolveSameSite(),
  path: "/",
  maxAge: 30 * 24 * 60 * 60 * 1000, // 30 Days
};



/**
 * Register
 */
const register = async (req, res, next) => {
  try {
    
      // Get IP Address and User Agent
      const ipAddress =
        req.headers["x-forwarded-for"] ||
        req.socket.remoteAddress;

      const userAgent =
        req.headers["user-agent"];
        
    const { firstName, lastName, email, password } =
      req.body;

    const result = await registerUser({
      firstName,
      lastName,
      email,
      password,
      userAgent,
      ipAddress
    });

    res.cookie(
      "refreshToken",
      result.refreshToken,
      refreshCookieOptions
    );

    return res.status(201).json({
      success: true,
      message: "Registration successful.",
      accessToken: result.accessToken,
      user: result.user,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Login
 */
const login = async (req, res, next) => {
  try {
      // Get IP Address and User Agent
      const ipAddress =
        req.headers["x-forwarded-for"] ||
        req.socket.remoteAddress;

      const userAgent =
        req.headers["user-agent"];
  

    const { email, password } = req.body;

    const result = await loginUser({
      email,
      password,
      userAgent,
      ipAddress,
    });

    res.cookie(
      "refreshToken",
      result.refreshToken,
      refreshCookieOptions
    );

    return res.json({
      success: true,
      message: "Login successful.",
      accessToken: result.accessToken,
      user: result.user,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Refresh Access Token
 */
const refresh = async (req, res, next) => {
  try {

      // Get IP Address and User Agent
      const ipAddress =
        req.headers["x-forwarded-for"] ||
        req.socket.remoteAddress;

      const userAgent =
        req.headers["user-agent"];
  

    const refreshToken = req.cookies?.refreshToken;

    // Not signed in on this browser: a normal, expected answer
    if (!refreshToken) {
      return res.status(401).json({
        success: false,
        message: "No refresh session.",
      });
    }

    const result = await refreshAccessToken(
      refreshToken,
      userAgent,
      ipAddress,
    );

    // No new token in the cross-tab grace path: keep the cookie the
    // other tab's response already set
    if (result.refreshToken) {
      res.cookie(
        "refreshToken",
        result.refreshToken,
        refreshCookieOptions
      );
    }

    return res.status(200).json({
      success: true,
      accessToken: result.accessToken,
      user: result.user,
    });
  } catch (error) {
    if (error.status === 401) {
      // Drop the unusable cookie so the browser stops sending it
      res.clearCookie("refreshToken", refreshCookieOptions);

      return res.status(401).json({
        success: false,
        message: error.message,
      });
    }

    next(error);
  }
};

/**
 * Logout Current Device
 */
const logout = async (req, res, next) => {
  try {
    const refreshToken = req.cookies?.refreshToken;

    await logoutUser(refreshToken);

    res.clearCookie(
      "refreshToken",
      refreshCookieOptions
    );

    return res.status(200).json({
      success: true,
      message: "Logged out successfully.",
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Logout From All Devices
 */
const logoutAll = async (
  req,
  res,
  next
) => {
  try {
    await logoutAllDevices(req.user.id);

    res.clearCookie(
      "refreshToken",
      refreshCookieOptions
    );

    return res.status(200).json({
      success: true,
      message:
        "Logged out from all devices successfully.",
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Forgot Password
 */
const forgotPasswordController = async (
  req,
  res,
  next
) => {
  try {
    const { email } = req.body;

    const result = await forgotPassword(email);

    return res.status(200).json({
      success: true,
      message: result.message,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Reset Password
 */
const resetPasswordController = async (
  req,
  res,
  next
) => {
  try {
    const { token } = req.params;
    const { password } = req.body;

    const result = await resetPassword(
      token,
      password
    );

    res.clearCookie(
      "refreshToken",
      refreshCookieOptions
    );

    return res.status(200).json({
      success: true,
      message: result.message,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get Current User
 */
const me = async (req, res, next) => {
  try {
    const user = await getCurrentUser(
      req.user.id
    );

    return res.status(200).json({
      success: true,
      user,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  register,
  login,
  refresh,
  logout,
  logoutAll,
  forgotPassword: forgotPasswordController,
  resetPassword: resetPasswordController,
  me,
};