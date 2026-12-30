const crypto = require("node:crypto");

const EmailPreference = require("../models/EmailPreference");
const User = require("../models/User");
const { isValidEmail } = require("../utils/email");

const getRecipient = (userId) =>
  User.findById(userId).select("firstName email isEmailVerified status").lean();

/** Only while the account still has the address the code was sent to. */
const markEmailVerified = async (userId, email) => {
  const result = await User.updateOne({ _id: userId, email }, { $set: { isEmailVerified: true } });
  return result.matchedCount === 1;
};

const getPreference = (userId) => EmailPreference.findOne({ user: userId }).lean();

const save = (userId, changes) =>
  EmailPreference.findOneAndUpdate(
    { user: userId },
    { $set: changes },
    { returnDocument: "after", upsert: true, runValidators: true }
  ).lean();

/** The unsubscribe link of one person never changes once it exists. */
const optIn = async (userId, consent) => {
  await save(userId, { productUpdates: true, unsubscribedAt: null, ...consent });
  await EmailPreference.updateOne(
    { user: userId, unsubscribeToken: { $exists: false } },
    { $set: { unsubscribeToken: crypto.randomBytes(32).toString("base64url") } }
  );
};

const optOut = (userId, at) => save(userId, { productUpdates: false, unsubscribedAt: at });

const unsubscribeByToken = async (unsubscribeToken, at) => {
  await EmailPreference.updateOne(
    { unsubscribeToken, productUpdates: true },
    { $set: { productUpdates: false, unsubscribedAt: at } }
  );
};

const suppress = async (userId, reason, at) => {
  await EmailPreference.updateOne(
    { user: userId, suppressedAt: null },
    { $set: { suppressedAt: at, suppressedReason: reason } }
  );
};

/** Stores a new code unless one was sent after `sentBefore`. */
const startConfirmation = async (userId, confirmation, sentBefore) => {
  await save(userId, {});
  const result = await EmailPreference.updateOne(
    {
      user: userId,
      $or: [{ confirmation: null }, { "confirmation.sentAt": { $lte: sentBefore } }],
    },
    { $set: { confirmation } }
  );
  return result.matchedCount === 1;
};

/** Counts an attempt before the code is compared, so none is free. */
const useConfirmationAttempt = async (userId, now, maxAttempts) => {
  const preference = await EmailPreference.findOneAndUpdate(
    {
      user: userId,
      "confirmation.expiresAt": { $gt: now },
      "confirmation.attempts": { $lt: maxAttempts },
    },
    { $inc: { "confirmation.attempts": 1 } },
    { returnDocument: "after" }
  ).lean();
  return preference?.confirmation ?? null;
};

const clearConfirmation = async (userId) => {
  await EmailPreference.updateOne({ user: userId }, { $set: { confirmation: null } });
};

/* Who can receive announcements */

const CONSENTED = Object.freeze({
  productUpdates: true,
  suppressedAt: null,
  unsubscribeToken: { $type: "string" },
});
const REACHABLE = Object.freeze({ status: "active", isEmailVerified: true });

/**
 * The accounts that can receive announcements now: active, with a verified
 * address, consent and no permanent bounce or complaint. Pages through
 * consents in _id order; `users` limits it to those accounts.
 */
const eligiblePage = async ({ afterId = null, limit = 500, users = null, match = {} } = {}) => {
  const preferences = await EmailPreference.find({
    ...CONSENTED,
    ...(users ? { user: { $in: users } } : {}),
    ...(afterId ? { _id: { $gt: afterId } } : {}),
  })
    .select("user +unsubscribeToken")
    .sort({ _id: 1 })
    .limit(limit)
    .lean();
  if (preferences.length === 0) return { recipients: [], nextId: null };

  const accounts = await User.find({
    ...match,
    ...REACHABLE,
    _id: { $in: preferences.map(({ user }) => user) },
  })
    .select("firstName lastName email")
    .lean();
  const byId = new Map(accounts.map((account) => [String(account._id), account]));
  return {
    recipients: preferences.flatMap(({ user, unsubscribeToken }) => {
      const account = byId.get(String(user));
      return account && isValidEmail(account.email) ? [{ ...account, unsubscribeToken }] : [];
    }),
    nextId: preferences.length === limit ? preferences.at(-1)._id : null,
  };
};

/** One person, if they can receive an announcement right now. */
const eligibleRecipient = async (userId) =>
  (await eligiblePage({ users: [userId], limit: 1 })).recipients[0] ?? null;

const ensureIndexes = () => EmailPreference.init();

module.exports = {
  getRecipient,
  markEmailVerified,
  getPreference,
  optIn,
  optOut,
  unsubscribeByToken,
  suppress,
  startConfirmation,
  useConfirmationAttempt,
  clearConfirmation,
  eligiblePage,
  eligibleRecipient,
  ensureIndexes,
};
