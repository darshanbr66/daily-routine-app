const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

const SAVINGS_ACTIONS = [
  "saved",
  "unsaved",
  "additional",
  "additional_reversed",
];

/**
 * Append-only audit log, written in the same transaction as the entry it
 * describes. There is no API to change or delete a record.
 *
 *   saved, unsaved       the day's target was ticked or unticked
 *   additional           more money added to a saved day, on top of the
 *                        target; each one is a transaction of its own
 *   additional_reversed  undoes the additional transaction in `reverses`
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
      match: /^daily-savings-\d{4}(-\d{2}-\d{2})?$/,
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

    // The day's target, or the money moved by an additional transaction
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

    // additional_reversed only
    reverses: {
      type: mongoose.Schema.Types.ObjectId,
      default: undefined,
    },

    // Client's Idempotency-Key (additional only)
    requestKey: {
      type: String,
      default: undefined,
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

// A repeated request can't be recorded twice
savingsEventSchema.index(
  { user: 1, requestKey: 1 },
  {
    unique: true,
    partialFilterExpression: { requestKey: { $type: "string" } },
  }
);

// An additional transaction can be reversed only once
savingsEventSchema.index(
  { reverses: 1 },
  {
    unique: true,
    partialFilterExpression: { reverses: { $type: "objectId" } },
  }
);

preventMutation(savingsEventSchema);

module.exports = mongoose.model("SavingsEvent", savingsEventSchema);
module.exports.SAVINGS_ACTIONS = SAVINGS_ACTIONS;
