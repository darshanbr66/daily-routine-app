const adminService = require("../services/admin.service");
const { paginated } = require("../utils/paginated");
const {
  objectId,
  parseAuditList,
  parseContentList,
  parseRoleChange,
  parseSavingsHistory,
  parseShareList,
  parseStatusChange,
  parseUserList,
} = require("../validators/admin.validator");

const userIdOf = (req) => objectId(req.params.id, "user");

const getDashboardStats = async (req, res) => {
  res.json({ success: true, data: await adminService.getDashboardStats() });
};

const getUsers = async (req, res) => {
  const query = parseUserList(req.query);
  const { items, total } = await adminService.getUsers(query);
  res.json(paginated(items, total, query));
};

const getUserById = async (req, res) => {
  res.json({ success: true, data: await adminService.getUserById(userIdOf(req)) });
};

/** tasks, habits, goals, events, notes or routines */
const getUserContent = (kind) => async (req, res) => {
  const userId = userIdOf(req);
  const query = parseContentList(kind, req.query);
  const { items, total, summary } = await adminService.getContent(kind, userId, query);
  res.json(paginated(items, total, query, summary ? { summary } : {}));
};

const getUserOverview = async (req, res) => {
  res.json({ success: true, data: await adminService.getOverview(userIdOf(req)) });
};

const getUserShares = async (req, res) => {
  const userId = userIdOf(req);
  const query = parseShareList(req.query);
  const { items, total } = await adminService.getShares(userId, query);
  res.json(paginated(items, total, query));
};

const getUserSavings = async (req, res) => {
  res.json({ success: true, data: await adminService.getSavings(userIdOf(req)) });
};

const getUserSavingsHistory = async (req, res) => {
  const userId = userIdOf(req);
  const query = parseSavingsHistory(req.query);
  const { items, total } = await adminService.getSavingsHistory(userId, query);
  res.json(paginated(items, total, query));
};

const getUserSplit = async (req, res) => {
  res.json({ success: true, data: await adminService.getSplit(userIdOf(req)) });
};

const showNoteContent = async (req, res) => {
  const data = await adminService.viewNote(
    req.user.id,
    userIdOf(req),
    objectId(req.params.noteId, "note")
  );
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data });
};

const changeStatus = async (req, res) => {
  const data = await adminService.changeStatus(
    req.user.id,
    userIdOf(req),
    parseStatusChange(req.body)
  );
  res.json({ success: true, data });
};

const changeRole = async (req, res) => {
  const data = await adminService.changeRole(
    req.user.id,
    userIdOf(req),
    parseRoleChange(req.body)
  );
  res.json({ success: true, data });
};

const getSessions = async (req, res) => {
  res.json({ success: true, data: await adminService.getSessions(userIdOf(req)) });
};

const revokeSessions = async (req, res) => {
  const data = await adminService.revokeSessions(req.user.id, userIdOf(req));
  res.json({ success: true, data });
};

const revokeSession = async (req, res) => {
  await adminService.revokeSession(
    req.user.id,
    userIdOf(req),
    objectId(req.params.sessionId, "session")
  );
  res.json({ success: true });
};

const getAuditLog = async (req, res) => {
  const query = parseAuditList(req.query);
  const { records, total } = await adminService.getAuditLog(query);
  res.json(paginated(records, total, query));
};

module.exports = {
  getDashboardStats,
  getUsers,
  getUserById,
  getUserContent,
  getUserOverview,
  getUserShares,
  getUserSavings,
  getUserSavingsHistory,
  getUserSplit,
  showNoteContent,
  changeStatus,
  changeRole,
  getSessions,
  revokeSessions,
  revokeSession,
  getAuditLog,
};
