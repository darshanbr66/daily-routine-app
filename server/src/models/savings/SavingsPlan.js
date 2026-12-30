const mongoose = require("mongoose");

/**
 * When a user's savings challenge starts. No document means none was
 * chosen: people who saved before this existed keep 1 January.
 */
const savingsPlanSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    // Day 1, "YYYY-MM-DD" in India
    startDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },

    // The last day: 31 December of the same year
    endDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },

    // Set with the first savings entry; the dates never change after that
    lockedAt: {
      type: Date,
      default: null,
    },
  },
  { collection: "savings_plans", timestamps: true }
);

savingsPlanSchema.index({ user: 1 }, { unique: true });

module.exports = mongoose.model("SavingsPlan", savingsPlanSchema);
