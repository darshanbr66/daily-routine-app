const adminRepository = require("../repositories/admin.repository");
const contentRepository = require("../repositories/adminContent.repository");
const sessionRepository = require("../repositories/session.repository");
const sharesRepository = require("../repositories/adminShares.repository");
const audit = require("./admin/audit");
const userActivity = require("./admin/userActivity");
const userActions = require("./admin/userActions");
const { indiaNow } = require("./savings/challenge");

const DAY_MS = 24 * 60 * 60 * 1000;
// India has one offset all year
const INDIA_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MONTHS_SHOWN = 6;

const notFound = (what) =>
  Object.assign(new Error(`${what} not found.`), { status: 404 });

const requireUser = async (userId) => {
  if (!(await adminRepository.userExists(userId))) throw notFound("User");
};

/** The last `count` calendar months in India, this one first. */
const lastMonths = (now, count) => {
  const india = new Date(now.getTime() + INDIA_OFFSET_MS);
  const start = (back) =>
    new Date(Date.UTC(india.getUTCFullYear(), india.getUTCMonth() - back, 1));
  return Array.from({ length: count }, (_, back) => ({
    month: start(back).toISOString().slice(0, 7),
    from: new Date(start(back) - INDIA_OFFSET_MS),
    to: new Date(start(back - 1) - INDIA_OFFSET_MS),
  }));
};

const getRegistrations = async (now) => {
  const daysAgo = (days) => new Date(now.getTime() - days * DAY_MS);
  const months = lastMonths(now, MONTHS_SHOWN);
  const [last30Days, previous30Days, ...counts] = await Promise.all([
    adminRepository.countRegistered(daysAgo(30), new Date(now.getTime() + 1)),
    adminRepository.countRegistered(daysAgo(60), daysAgo(30)),
    ...months.map(({ from, to }) => adminRepository.countRegistered(from, to)),
  ]);
  return {
    last30Days,
    previous30Days,
    months: months.map(({ month }, index) => ({ month, count: counts[index] })),
  };
};

const getDashboardStats = async (now = new Date()) => {
  const [totalUsers, activeUsers, blockedUsers, admins, registrations] = await Promise.all([
    adminRepository.countUsers(),
    adminRepository.countUsers({ status: "active" }),
    adminRepository.countUsers({ status: "blocked" }),
    adminRepository.countUsers({ role: "admin" }),
    getRegistrations(now),
  ]);
  return { totalUsers, activeUsers, blockedUsers, admins, registrations };
};

const getUsers = (query) => adminRepository.listUsers(query);

const getUserById = async (userId) => {
  const user = await adminRepository.getUserById(userId);
  if (!user) throw notFound("User");
  return {
    statusReason: "",
    statusChangedAt: null,
    ...user,
    ...(await adminRepository.getEmailConsent(userId)),
  };
};

/** Event dates are midnight UTC of their day; "today" is India's. */
const PREPARE = {
  events: ({ when, ...query }) => {
    const today = new Date(indiaNow().date);
    if (when === "past") return { ...query, before: today, sort: "latest" };
    if (when === "upcoming" && !(query.from > today)) return { ...query, from: today };
    return query;
  },
};

const COMPLETE = {
  // The same "today" as when the user ticks a habit (habit.service.js)
  habits: (items) => {
    const today = new Date().setHours(0, 0, 0, 0);
    return items.map((habit) => ({
      ...habit,
      doneToday: Boolean(habit.lastCompletedAt) && habit.lastCompletedAt.getTime() >= today,
    }));
  },
  notes: async (items) => {
    const shared = await sharesRepository.sharedNoteIds(items.map(({ _id }) => _id));
    return items.map((note) => ({ ...note, isShared: shared.has(String(note._id)) }));
  },
};

/** One of the content tabs: tasks, habits, goals, events, notes, routines. */
const getContent = async (kind, userId, query) => {
  await requireUser(userId);
  const list = await contentRepository.lists[kind](userId, PREPARE[kind]?.(query) ?? query);
  return COMPLETE[kind] ? { ...list, items: await COMPLETE[kind](list.items) } : list;
};

/** getOverview, getShares, getSavings, getSavingsHistory or getSplit */
const activity = (read) => async (userId, query) => {
  const user = await adminRepository.getAccount(userId);
  if (!user) throw notFound("User");
  return read(user, query);
};

/** The text of a note. Without a record of who read it, nobody reads it. */
const viewNote = async (actorId, userId, noteId) => {
  const note = await contentRepository.noteContent(userId, noteId);
  if (!note) throw notFound("Note");
  await audit.record({
    actor: actorId,
    action: "note.viewed",
    targetType: "note",
    targetId: noteId,
    user: userId,
  });
  return { id: String(note._id), content: note.content ?? "" };
};

const getSessions = async (userId) => {
  await requireUser(userId);
  const sessions = await sessionRepository.findActiveByUser(userId);
  return sessions.map(({ _id, userAgent, createdAt, rotatedAt, expiresAt }) => ({
    id: String(_id),
    userAgent,
    createdAt,
    lastUsedAt: rotatedAt ?? createdAt,
    expiresAt,
  }));
};

const revokeSessions = async (actorId, userId) => {
  await requireUser(userId);
  return { revoked: await userActions.revokeSessions(actorId, userId) };
};

const thenRead = (change) => async (actorId, userId, body) => {
  await change(actorId, userId, body);
  return getUserById(userId);
};

module.exports = {
  lastMonths,
  getDashboardStats,
  getUsers,
  getUserById,
  getContent,
  getOverview: activity(userActivity.getOverview),
  getShares: activity(userActivity.getShares),
  getSavings: activity(userActivity.getSavings),
  getSavingsHistory: activity(userActivity.getSavingsHistory),
  getSplit: activity(userActivity.getSplit),
  viewNote,
  getSessions,
  revokeSessions,
  revokeSession: userActions.revokeSession,
  changeStatus: thenRead(userActions.changeStatus),
  changeRole: thenRead(userActions.changeRole),
  getAuditLog: audit.list,
};
