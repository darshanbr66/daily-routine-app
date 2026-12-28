const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

const SAVINGS_ACTIONS = ["saved", "unsaved"];

/**
 * Append-only audit log: one record per tick or untick, written in the
 * same transaction as the entry it describes. There is no API to change
 * or delete a record.
 */
const savingsEventSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    challenge: {
      type: String,
      required: true,
      match: /^daily-savings-\d{4}$/,
    },

    day: {
      type: Number,
      required: true,
      min: 1,
      max: 366,
    },

    date: {
      type: String,
      required: true,
    },

    amount: {
      type: Number,
      required: true,
    },

    // Part paid from Extra Savings, or returned to it by an untick
    extraAmount: {
      type: Number,
      default: 0,
      min: 0,
    },

    action: {
      type: String,
      enum: SAVINGS_ACTIONS,
      required: true,
    },

    // The entry's version after this change
    version: {
      type: Number,
      required: true,
      min: 1,
    },

    // Server time of the change (UTC)
    at: {
      type: Date,
      required: true,
    },
  },
  { collection: "savings_events" }
);

// One record per change of an entry
savingsEventSchema.index(
  { user: 1, challenge: 1, day: 1, version: 1 },
  { unique: true }
);

// Newest-first history of one year
savingsEventSchema.index({ user: 1, challenge: 1, at: -1, _id: -1 });

preventMutation(savingsEventSchema);

module.exports = mongoose.model("SavingsEvent", savingsEventSchema);
module.exports.SAVINGS_ACTIONS = SAVINGS_ACTIONS;
