import api from "@/api/axios";

const content = ({ data }) => data.data;

/** `pagination` is missing while the API is older than this page. */
const page = ({ data }) => ({
  items: data.data,
  pagination: data.pagination,
  summary: data.summary,
});

export const getDashboardStats = () => api.get("/admin/dashboard").then(content);

export const getUsers = (params) => api.get("/admin/users", { params }).then(page);

export const getUser = (userId) => api.get(`/admin/users/${userId}`).then(content);

/** kind: tasks, habits, goals, events, notes, routines, shares or savings/history */
export const getUserContent = (userId, kind, params) =>
  api.get(`/admin/users/${userId}/${kind}`, { params }).then(page);

/** name: overview, savings or split */
export const getUserView = (userId, name) =>
  api.get(`/admin/users/${userId}/${name}`).then(content);

export const showNoteContent = (userId, noteId) =>
  api.post(`/admin/users/${userId}/notes/${noteId}/content`).then(content);

export const updateUserStatus = (userId, change) =>
  api.patch(`/admin/users/${userId}/status`, change).then(content);

export const updateUserRole = (userId, role) =>
  api.patch(`/admin/users/${userId}/role`, { role }).then(content);

export const getUserSessions = (userId) =>
  api.get(`/admin/users/${userId}/sessions`).then(content);

/** One session, or all of them without a sessionId. */
export const revokeUserSessions = (userId, sessionId) =>
  api.delete(`/admin/users/${userId}/sessions${sessionId ? `/${sessionId}` : ""}`);

export const getAuditLog = (params) => api.get("/admin/audit", { params }).then(page);
