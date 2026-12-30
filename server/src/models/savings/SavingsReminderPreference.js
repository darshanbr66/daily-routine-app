const mongoose = require("mongoose");

/**
 * One user's savings reminder settings. No document means reminders were
 * never turned on: they are off until the user asks for them.
 */
const savingsReminderPreferenceSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    enabled: {
      type: Boolean,
      default: false,
    },

    // "HH:MM" in India, in 5-minute steps (how often the job runs)
    time: {
      type: String,
      default: "09:00",
      match: /^([01]\d|2[0-3]):[0-5][05]$/,
    },

    // Remind only during this challenge year; null: whichever year it is
    year: {
      type: Number,
      default: null,
    },

    // Reminders start again on this date in India, "YYYY-MM-DD"
    pausedUntil: {
      type: String,
      default: null,
    },

    // The code last emailed to confirm the account's address
    confirmation: {
      type: new mongoose.Schema(
        {
          email: String,
          codeHash: String,
          // For the email's Copy code button: the code, encrypted with a
          // ticket that only the email contains
          ticketHash: String,
          sealedCode: String,
          sentAt: Date,
          expiresAt: Date,
          attempts: Number,
        },
        { _id: false }
      ),
      default: null,
    },
  },
  { collection: "savings_reminder_preferences", timestamps: true }
);

savingsReminderPreferenceSchema.index({ user: 1 }, { unique: true });

// Opening the Copy code link
savingsReminderPreferenceSchema.index(
  { "confirmation.ticketHash": 1 },
  { sparse: true }
);

// The job reads everyone with reminders on, in _id order
savingsReminderPreferenceSchema.index({ enabled: 1, _id: 1 });

module.exports = mongoose.model(
  "SavingsReminderPreference",
  savingsReminderPreferenceSchema
);
