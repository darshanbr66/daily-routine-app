const mongoose = require("mongoose");

/**
 * Current state of one day of one user's yearly savings challenge.
 * Created the first time the day is ticked or funded; no document means
 * "not saved". Every value is set by the server (services/savings).
 */
const savingsEntrySchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    // "daily-savings-2027": keeps every year separate. With the first day
    // when that isn't 1 January: "daily-savings-2027-01-05"
    challenge: {
      type: String,
      required: true,
      match: /^daily-savings-\d{4}(-\d{2}-\d{2})?$/,
      immutable: true,
    },

    day: {
      type: Number,
      required: true,
      min: 1,
      max: 366,
      validate: Number.isInteger,
      immutable: true,
    },

    // Calendar date of the day, "YYYY-MM-DD" (not when it was ticked)
    date: {
      type: String,
      required: true,
      immutable: true,
    },

    // Whole rupees
    amount: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
      immutable: true,
    },

    // Ticked: the whole amount is saved
    saved: {
      type: Boolean,
      required: true,
    },

    // Part of the amount that came from Extra Savings (0..amount). Below
    // the full amount the day stays unticked. Missing on older records: 0.
    extraAmount: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },

    // Money added on top of the target, as separate SavingsEvents. Never
    // part of the target or of extraAmount. Missing on older records: 0.
    additionalAmount: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },

    // Server time of the current tick; null while unticked
    savedAt: {
      type: Date,
      default: null,
    },

    lastChangedAt: {
      type: Date,
      required: true,
    },

    // Number of changes so far. A SavingsEvent carries the version it
    // produced; a partial allocation has no SavingsEvent.
    version: {
      type: Number,
      required: true,
      min: 1,
    },
  },
  { collection: "savings_entries" }
);

// One entry per user, year and day
savingsEntrySchema.index({ user: 1, challenge: 1, day: 1 }, { unique: true });

module.exports = mongoose.model("SavingsEntry", savingsEntrySchema);
