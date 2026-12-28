const mongoose = require("mongoose");

/**
 * One user's Extra Savings balance, shared by all years. Every ledger
 * transaction updates this document in the same MongoDB transaction, so
 * two requests can never spend the same rupee: one of them has to start
 * again and sees the new balance.
 */
const savingsExtraAccountSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    // Whole rupees; always equal to the newest transaction's balanceAfter
    balance: {
      type: Number,
      required: true,
      min: 0,
    },

    // Number of ledger transactions so far
    seq: {
      type: Number,
      required: true,
      min: 1,
    },
  },
  { collection: "savings_extra_accounts" }
);

savingsExtraAccountSchema.index({ user: 1 }, { unique: true });

module.exports = mongoose.model(
  "SavingsExtraAccount",
  savingsExtraAccountSchema
);
