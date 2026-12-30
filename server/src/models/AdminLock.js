const mongoose = require("mongoose");

/**
 * Named locks (services/admin/lock.js):
 *   admins         written by every role or status change, so two of them
 *                  can never be decided at the same moment
 *   announcements  held by the one running announcement job
 */
const adminLockSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    changes: { type: Number, default: 0 },
    token: { type: String, default: null },
    expiresAt: { type: Date, default: null },
  },
  { collection: "admin_locks", versionKey: false }
);

module.exports = mongoose.model("AdminLock", adminLockSchema);
