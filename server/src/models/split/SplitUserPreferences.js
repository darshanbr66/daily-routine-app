const mongoose = require("mongoose");

const { Schema } = mongoose;

/**
 * Split & Settle preferences (database design §3.12; API §3.11). Kept out
 * of the User model. A missing document means the defaults: dashboard
 * card visible and unmasked (C4), every email OFF (opt-in, C14). In-app
 * notifications are always on.
 */
const schema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    dashboardCard: {
      visible: { type: Boolean, default: true },
      maskAmounts: { type: Boolean, default: false },
    },
    email: {
      settlementConfirmations: { type: Boolean, default: false },
      reminders: { type: Boolean, default: false },
    },
    defaultCurrency: { type: String, default: "INR", enum: ["INR"] },
  },
  { timestamps: { createdAt: false, updatedAt: true }, collection: "split_user_preferences" }
);

schema.index({ user: 1 }, { unique: true });

module.exports = mongoose.model("SplitUserPreferences", schema);
