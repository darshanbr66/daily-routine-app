const express = require("express");

const router = express.Router();

const { authenticate } = require("../middleware/auth.middleware");
const {
  codeViewLimiter,
  savingsWriteLimiter,
  reminderCodeLimiter,
} = require("../middleware/savings/rateLimit");

const savingsController = require("../controllers/savings.controller");

/**
 * Year range and years with savings
 */
router.get("/years", authenticate, savingsController.getYears);

/**
 * Choose when the challenge starts, until the first day is saved
 */
router.put(
  "/start-date",
  authenticate,
  savingsWriteLimiter,
  savingsController.setStartDate
);

/**
 * The currency amounts are shown in; nothing is converted
 */
router.put(
  "/currency",
  authenticate,
  savingsWriteLimiter,
  savingsController.setCurrency
);

/**
 * One year: every day and the summary
 */
router.get("/years/:year", authenticate, savingsController.getYear);

/**
 * Mark a day as saved or unsaved
 */
router.put(
  "/years/:year/entries/:day",
  authenticate,
  savingsWriteLimiter,
  savingsController.setEntry
);

/**
 * One day and the transactions that make up its money
 */
router.get(
  "/years/:year/entries/:day",
  authenticate,
  savingsController.getDay
);

/**
 * Add another amount to a saved day (needs an Idempotency-Key)
 */
router.post(
  "/years/:year/entries/:day/additional",
  authenticate,
  savingsWriteLimiter,
  savingsController.addAdditional
);

/**
 * Correct an additional amount with an opposite transaction
 */
router.post(
  "/additional/:id/reversal",
  authenticate,
  savingsWriteLimiter,
  savingsController.reverseAdditional
);

/**
 * Audit history of one year
 */
router.get("/years/:year/history", authenticate, savingsController.getHistory);

/**
 * Use Extra Savings for a day (needs an Idempotency-Key)
 */
router.post(
  "/years/:year/entries/:day/allocations",
  authenticate,
  savingsWriteLimiter,
  savingsController.allocate
);

/**
 * Extra Savings: balance and ledger
 */
router.get("/extra", authenticate, savingsController.getExtra);
router.get(
  "/extra/transactions",
  authenticate,
  savingsController.getExtraTransactions
);

/**
 * Add to Extra Savings (needs an Idempotency-Key)
 */
router.post(
  "/extra/deposits",
  authenticate,
  savingsWriteLimiter,
  savingsController.deposit
);

/**
 * Correct a deposit or allocation with an opposite transaction
 */
router.post(
  "/extra/transactions/:id/reversal",
  authenticate,
  savingsWriteLimiter,
  savingsController.reverseTransaction
);

/**
 * Reminder settings of the signed-in user
 */
router.get("/reminders", authenticate, savingsController.getReminders);
router.patch(
  "/reminders",
  authenticate,
  savingsWriteLimiter,
  savingsController.updateReminders
);

/**
 * Confirm the account's own email address with an emailed code
 */
router.post(
  "/reminders/email-code",
  authenticate,
  reminderCodeLimiter,
  savingsController.sendReminderCode
);
// No sign-in: the ticket from the email is the proof (see viewCode)
router.post(
  "/reminders/email-code/view",
  codeViewLimiter,
  savingsController.viewReminderCode
);
router.post(
  "/reminders/email-code/confirm",
  authenticate,
  savingsWriteLimiter,
  savingsController.confirmReminderCode
);

module.exports = router;
