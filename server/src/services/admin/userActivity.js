const overviewRepository = require("../../repositories/adminOverview.repository");
const savingsRepository = require("../../repositories/adminSavings.repository");
const sharesRepository = require("../../repositories/adminShares.repository");
const splitRepository = require("../../repositories/adminSplit.repository");
const { isSplitEnabled } = require("../../utils/split/flags");
// Read only: the same sums as the user sees on their own Savings page
const challenge = require("../savings/challenge");
const extraService = require("../savings/extra.service");
const savingsService = require("../savings/savings.service");
const { summarize } = require("../savings/views");
const { person } = require("./audit");

/** Read-only views of what a user does in each module. `user`: id and email. */
const getShares = async (user, query) => {
  const { items, total } = await sharesRepository.listShares(user, query);
  const isReceived = query.direction === "received";
  const isUser = (recipient) =>
    String(recipient.user) === String(user._id) || recipient.email === user.email;

  const ids = items.flatMap(({ owner, recipients }) =>
    isReceived ? [owner] : recipients.map((recipient) => recipient.user).filter(Boolean)
  );
  const accounts = await sharesRepository.getPeople(ids);
  const people = new Map(accounts.map((account) => [String(account._id), person(account)]));

  /** Other recipients of a note shared with this user aren't shown. */
  const recipientsOf = ({ recipients }) =>
    recipients.map(({ user: account, email }) => people.get(String(account)) ?? { id: null, name: email, email });

  return {
    total,
    items: items.map((share) => {
      const mine = isReceived ? share.recipients.filter(isUser) : [];
      return {
        id: String(share._id),
        title: share.note.title,
        kind: share.kind,
        // Someone added by email only can never edit
        permission:
          isReceived && !mine.some((recipient) => recipient.user) ? "view" : share.permission,
        state: share.state,
        includeAttachments: share.includeAttachments,
        views: share.views,
        lastViewedAt: share.lastViewedAt ?? null,
        sharedAt: mine[0]?.addedAt ?? share.createdAt,
        expiresAt: share.expiresAt ?? null,
        endedAt: share.endedAt ?? null,
        ...(isReceived
          ? { owner: people.get(String(share.owner)) ?? null }
          : { recipients: recipientsOf(share) }),
      };
    }),
  };
};

const getSavings = async (user) => {
  const [overview, { balance }, preference, lastReminder] = await Promise.all([
    savingsService.getYears(user._id),
    extraService.getBalance(user._id),
    savingsRepository.getReminderPreference(user._id),
    savingsRepository.getLastReminder(user._id),
  ]);
  const { plan, currency, years, defaultYear } = overview;
  const isStarted = !plan.needsStartDate;
  const { startDate } = plan;

  // The running year too, when nothing is saved in it yet
  const all =
    !isStarted || years.some(({ year }) => year === defaultYear)
      ? years
      : [...years, { year: defaultYear, ...summarize(defaultYear, null, challenge.indiaNow(), startDate) }];

  return {
    isStarted,
    startDate,
    endDate: plan.endDate,
    isLocked: plan.locked,
    currency,
    extraBalance: balance,
    years: all
      .map(({ year, targetAmount, savedAmount, additionalAmount, outstandingAmount, outstandingDays, totalDays, savedDays, percentage }) => ({
        year, targetAmount, savedAmount, additionalAmount, outstandingAmount, outstandingDays, totalDays, savedDays, percentage,
      }))
      .sort((a, b) => b.year - a.year),
    reminder: {
      enabled: preference?.enabled ?? false,
      time: preference?.time ?? null,
      year: preference?.year ?? null,
      pausedUntil: preference?.pausedUntil ?? null,
      last: lastReminder
        ? {
            date: lastReminder.date,
            status: lastReminder.status,
            attempts: lastReminder.attempts,
            sentAt: lastReminder.sentAt,
            error: lastReminder.lastError,
          }
        : null,
    },
  };
};

const getSavingsHistory = async (user, { type, ...query }) => {
  const read = type === "extra" ? savingsRepository.extraHistory : savingsRepository.challengeHistory;
  const { items, total } = await read(user._id, query);
  return {
    total,
    items: items.map(({ _id, action, type: extraType, challenge: _challenge, ...record }) => ({
      id: String(_id),
      action: action ?? extraType,
      ...record,
    })),
  };
};

const getSplit = async (user) => ({
  enabled: isSplitEnabled(),
  ...(await splitRepository.countActivity(user._id)),
});

const getOverview = async (user) => {
  const { _id: userId } = user;
  const today = new Date(challenge.indiaNow().date);
  const [content, lastActiveAt, sent, received, savings, split] = await Promise.all([
    overviewRepository.countContent(userId, today),
    overviewRepository.lastSessionUse(userId),
    sharesRepository.countActiveShares(user, "sent"),
    sharesRepository.countActiveShares(user, "received"),
    savingsService.getYears(userId),
    splitRepository.countActivity(userId),
  ]);
  return {
    lastActiveAt,
    ...content,
    shared: { sent, received },
    savings: { savedDays: savings.years.reduce((sum, { savedDays }) => sum + savedDays, 0) },
    split: { activeGroups: split.activeGroups, expensesAdded: split.expensesAdded },
  };
};

module.exports = { getOverview, getShares, getSavings, getSavingsHistory, getSplit };
