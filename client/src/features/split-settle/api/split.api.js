import api from "@/api/axios";

/**
 * Split & Settle API (Phase 2: groups, members, invites; Phase 3: preview,
 * expenses, receipts).
 * Every function returns the `data` of the { success, data } envelope.
 */
const data = (response) => response.data.data;
const withKey = (key) => ({ headers: { "Idempotency-Key": key } });

export const listGroups = ({ includeFormer = false } = {}) =>
  api.get("/split/groups", { params: includeFormer ? { include: "former" } : {} }).then(data);

export const getGroup = (groupId) => api.get(`/split/groups/${groupId}`).then(data);

export const createGroup = ({ body, idempotencyKey }) =>
  api.post("/split/groups", body, withKey(idempotencyKey)).then(data);

export const updateGroup = ({ groupId, body }) => api.patch(`/split/groups/${groupId}`, body).then(data);

export const archiveGroup = (groupId) => api.post(`/split/groups/${groupId}/archive`).then(data);

export const unarchiveGroup = (groupId) => api.post(`/split/groups/${groupId}/unarchive`).then(data);

export const deleteGroup = (groupId) => api.delete(`/split/groups/${groupId}`).then(data);

export const addMember = ({ groupId, body }) => api.post(`/split/groups/${groupId}/members`, body).then(data);

export const updateMember = ({ groupId, memberId, body }) =>
  api.patch(`/split/groups/${groupId}/members/${memberId}`, body).then(data);

export const removeMember = ({ groupId, memberId, idempotencyKey }) =>
  api.delete(`/split/groups/${groupId}/members/${memberId}`, withKey(idempotencyKey)).then(data);

export const leaveGroup = ({ groupId, idempotencyKey }) =>
  api.post(`/split/groups/${groupId}/leave`, {}, withKey(idempotencyKey)).then(data);

export const transferOwnership = ({ groupId, toMemberId, idempotencyKey }) =>
  api.post(`/split/groups/${groupId}/transfer-ownership`, { toMemberId }, withKey(idempotencyKey)).then(data);

export const createInvite = ({ groupId, memberId }) =>
  api.post(`/split/groups/${groupId}/members/${memberId}/invite`).then(data);

export const revokeInvites = ({ groupId, memberId }) =>
  api.delete(`/split/groups/${groupId}/members/${memberId}/invite`).then(data);

export const previewInvite = (token) => api.get(`/split/invites/${encodeURIComponent(token)}`).then(data);

export const acceptInvite = (token) => api.post(`/split/invites/${encodeURIComponent(token)}/accept`).then(data);

/** Registered users for the member picker (existing endpoint). */
export const searchUsers = (q, { signal } = {}) =>
  api.get("/users/search", { params: { q }, signal }).then(data);

/* ------------------------------------------------------------------ */
/* Phase 3: preview, expenses, receipts                                */
/* ------------------------------------------------------------------ */

/** Server-side split preview (ADR-011 revised). Never authoritative. */
export const previewSplit = (body, { signal } = {}) => api.post("/split/preview", body, { signal }).then(data);

export const listExpenses = ({ groupId, cursor, includeDeleted = false, limit = 20 }) =>
  api
    .get(`/split/groups/${groupId}/expenses`, {
      params: { limit, ...(cursor ? { cursor } : {}), ...(includeDeleted ? { includeDeleted: "true" } : {}) },
    })
    .then(data);

export const getExpense = ({ groupId, expenseId }) => api.get(`/split/groups/${groupId}/expenses/${expenseId}`).then(data);

export const listRevisions = ({ groupId, expenseId }) =>
  api.get(`/split/groups/${groupId}/expenses/${expenseId}/revisions`).then(data);

export const createExpense = ({ groupId, body, idempotencyKey }) =>
  api.post(`/split/groups/${groupId}/expenses`, body, withKey(idempotencyKey)).then(data);

export const updateExpense = ({ groupId, expenseId, body, idempotencyKey }) =>
  api.put(`/split/groups/${groupId}/expenses/${expenseId}`, body, withKey(idempotencyKey)).then(data);

export const deleteExpense = ({ groupId, expenseId, version, idempotencyKey }) =>
  api
    .delete(`/split/groups/${groupId}/expenses/${expenseId}`, { params: { version: String(version) }, ...withKey(idempotencyKey) })
    .then(data);

export const restoreExpense = ({ groupId, expenseId, version, idempotencyKey }) =>
  api.post(`/split/groups/${groupId}/expenses/${expenseId}/restore`, { version }, withKey(idempotencyKey)).then(data);

export const uploadReceipt = ({ groupId, expenseId, file, idempotencyKey }) => {
  const form = new FormData();
  form.append("file", file, file.name || "receipt");
  // multipart: the instance default is JSON, which axios would otherwise use to serialize FormData
  return api
    .post(`/split/groups/${groupId}/expenses/${expenseId}/receipts`, form, {
      headers: { "Idempotency-Key": idempotencyKey, "Content-Type": "multipart/form-data" },
    })
    .then(data);
};

export const removeReceipt = ({ groupId, expenseId, fileId, idempotencyKey }) =>
  api.delete(`/split/groups/${groupId}/expenses/${expenseId}/receipts/${fileId}`, withKey(idempotencyKey)).then(data);

/** Receipt bytes as a Blob (authenticated request; shown via an object URL). */
export const fetchReceipt = ({ groupId, expenseId, fileId }) =>
  api.get(`/split/groups/${groupId}/expenses/${expenseId}/receipts/${fileId}`, { responseType: "blob" }).then((r) => r.data);
