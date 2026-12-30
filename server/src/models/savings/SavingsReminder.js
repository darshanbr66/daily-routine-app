const mongoose = require("mongoose");

/**
 * sending  claimed by a job, the email is on its way
 * sent     the email provider accepted it
 * retry    definitely not sent; tried again at nextAttemptAt
 * failed   given up: refused for good, too many attempts or the day ended
 * unknown  the provider may have accepted it but the answer was lost;
 *          never sent again, because a duplicate is worse than a gap
 */
const REMINDER_STATUSES = ["sending", "sent", "retry", "failed", "unknown"];

/**
 * Delivery record of one reminder. The unique index makes creating it an
 * atomic claim: of any number of jobs running at once, one can send it.
 */
const savingsReminderSchema = new mongoose.Schema(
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

    // Calendar date of the day, "YYYY-MM-DD"
    date: {
      type: String,
      required: true,
    },

    // The user's reminder time on that date
    scheduledFor: {
      type: Date,
      required: true,
    },

    status: {
      type: String,
      enum: REMINDER_STATUSES,
      required: true,
    },

    attempts: {
      type: Number,
      required: true,
      min: 1,
    },

    lastAttemptAt: {
      type: Date,
      required: true,
    },

    // Set only while "retry"
    nextAttemptAt: {
      type: Date,
      default: null,
    },

    // When the provider accepted the email
    sentAt: {
      type: Date,
      default: null,
    },

    // Masked: no addresses or credentials
    lastError: {
      type: String,
      default: null,
      maxlength: 400,
    },
  },
  { collection: "savings_reminders" }
);

savingsReminderSchema.index(
  { user: 1, challenge: 1, day: 1 },
  { unique: true }
);

// What was already sent on a date
savingsReminderSchema.index({ user: 1, date: 1 });

// Records a stopped job left behind, and failures to look into
savingsReminderSchema.index({ status: 1, date: 1 });

module.exports = mongoose.model("SavingsReminder", savingsReminderSchema);
