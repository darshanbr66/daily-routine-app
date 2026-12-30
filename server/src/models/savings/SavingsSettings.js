const mongoose = require("mongoose");

const CURRENCIES = [
  "INR",
  "USD",
  "EUR",
  "GBP",
  "AED",
  "SAR",
  "SGD",
  "AUD",
  "CAD",
];
const DEFAULT_CURRENCY = "INR";

/**
 * How a user wants Savings to look. No document means the defaults. The
 * currency is only shown beside amounts: none is stored with it, and
 * changing it converts nothing.
 */
const savingsSettingsSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    currency: {
      type: String,
      enum: CURRENCIES,
      default: DEFAULT_CURRENCY,
    },
  },
  { collection: "savings_settings", timestamps: true }
);

savingsSettingsSchema.index({ user: 1 }, { unique: true });

module.exports = mongoose.model("SavingsSettings", savingsSettingsSchema);
module.exports.CURRENCIES = CURRENCIES;
module.exports.DEFAULT_CURRENCY = DEFAULT_CURRENCY;
