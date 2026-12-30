const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    firstName: {
      type: String,
      required: true,
      trim: true,
    },

    lastName: {
      type: String,
      // required: true,
      trim: true,
    },

    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },

    password: {
      type: String,
      required: true,
      minlength: 8,
    },

    // Password Reset
    resetPasswordToken: {
      type: String,
      default: null,
    },

    resetPasswordExpires: {
      type: Date,
      default: null,
    },

    // No longer used (see UserSession); older accounts may still have values
    refreshToken: {
      type: String,
      default: null,
      select: false,
    },

    refreshTokenExpires: {
      type: Date,
      default: null,
      select: false,
    },

    // User Verification
    isEmailVerified: {
      type: Boolean,
      default: false,
    },

    avatar: {
      type: String,
      default: "",
    },

    role: {
      type: String,
      enum: ["user", "admin"],
      default: "user",
    },

    status: {
      type: String,
      enum: ["active", "inactive", "blocked"],
      default: "active",
    },

    // Written by an administrator, for administrators only
    statusReason: {
      type: String,
      default: "",
      maxlength: 300,
      select: false,
    },

    statusChangedAt: {
      type: Date,
      default: null,
      select: false,
    },
  },
  {
    timestamps: true,
  }
);

// Admin user list: newest first, by role and status
userSchema.index({ createdAt: -1, _id: -1 });
userSchema.index({ role: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model("User", userSchema);