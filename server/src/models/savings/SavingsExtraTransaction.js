const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

const EXTRA_TYPES = ["deposit", "allocation", "reversal"];


/**
 * Append-only Extra Savings ledger.
 *
 *   deposit     money added                      balance goes up
 *   allocation  money moved to a challenge day   balance goes down
 *   reversal    undoes the transactions in `reverses`: a deposit (down)
 *               or allocations of one day (up)
 *
 * Nothing is ever changed or deleted; a correction is a new reversal.
 */
const savingsExtraTransactionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    // 1, 2, 3… per user, without gaps
    seq: {
      type: Number,
      required: true,
      min: 1,
    },

    type: {
      type: String,
      enum: EXTRA_TYPES,
      required: true,
    },

    // Whole rupees moved, always positive
    amount: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },

    balanceAfter: {
      type: Number,
      required: true,
      min: 0,
    },

    // The challenge day the money went to or came back from
    challenge: {
      type: String,
      default: null,
    },
    day: {
      type: Number,
      default: null,
    },
    date: {
      type: String,
      default: null,
    },

    // Reversals only
    reverses: {
      type: [mongoose.Schema.Types.ObjectId],
      default: undefined,
    },

    // Client's Idempotency-Key (deposits and allocations)
    requestKey: {
      type: String,
      default: undefined,
    },

    // Server time (UTC)
    at: {
      type: Date,
      required: true,
    },
  },
  { collection: "savings_extra_transactions" }
);

savingsExtraTransactionSchema.index({ user: 1, seq: -1 }, { unique: true });

// A repeated request can't be recorded twice
savingsExtraTransactionSchema.index(
  { user: 1, requestKey: 1 },
  {
    unique: true,
    partialFilterExpression: { requestKey: { $type: "string" } },
  }
);

// A transaction can be reversed only once
savingsExtraTransactionSchema.index(
  { reverses: 1 },
  { unique: true, partialFilterExpression: { type: "reversal" } }
);

// Allocations of one day
savingsExtraTransactionSchema.index({ user: 1, challenge: 1, day: 1 });

preventMutation(savingsExtraTransactionSchema);

module.exports = mongoose.model(
  "SavingsExtraTransaction",
  savingsExtraTransactionSchema
);
