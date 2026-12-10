import api from "@/api/axios";

import { observeError, observeResponse } from "../lib/balances";
import { financialState } from "./financialState";

/**
 * Split & Settle API (Phase 2: groups, members, invites; Phase 3: preview,
 * expenses, receipts; Phase 4: financial visibility).
 * Every function returns the `data` of the { success, data } envelope.
 *
 * Every call is observed (phase-4 plan §9.4): a response that declares a
 * group locked or unverified, or a 423 GROUP_LOCKED, marks the group
 * hidden at once (cached figures are purged by useFinancialGuard); a
 * response that left before the group was hidden is scrubbed of figures.
 */
const data = (response) => response.data.data;
const withKey = (key) => ({ headers: { "Idempotency-Key": key } });

const tracked = async (groupId, request) => {
  const ticket = financialState.ticket();
  try {
    const response = await request();
    return observeResponse(financialState, { data: data(response), groupId, ticket });
  } catch (error) {
    observeError(financialState, { error, groupId });
    throw error;
  }
};

/** Refusal used when receipt bytes arrive for a group hidden meanwhile. */
const hiddenReceiptError = () => {
  const error = new Error("Receipts are hidden while balances are checked.");
  error.response = { status: 423, data: { code: "GROUP_LOCKED", message: "Receipts are hidden while balances are checked." } };
  return error;
};

export const listGroups = ({ includeFormer = false } = {}) =>
  tracked(null, () => api.get("/split/groups", { params: includeFormer ? { include: "former" } : {} }));

export const getGroup = (groupId) => tracked(groupId, () => api.get(`/split/groups/${groupId}`));

export const createGroup = ({ body, idempotencyKey }) =>
  tracked(null, () => api.post("/split/groups", body, withKey(idempotencyKey)));

export const updateGroup = ({ groupId, body }) => tracked(groupId, () => api.patch(`/split/groups/${groupId}`, body));

export const archiveGroup = (groupId) => tracked(groupId, () => api.post(`/split/groups/${groupId}/archive`));

export const unarchiveGroup = (groupId) => tracked(groupId, () => api.post(`/split/groups/${groupId}/unarchive`));

export const deleteGroup = (groupId) => tracked(groupId, () => api.delete(`/split/groups/${groupId}`));

export const addMember = ({ groupId, body }) => tracked(groupId, () => api.post(`/split/groups/${groupId}/members`, body));

export const updateMember = ({ groupId, memberId, body }) =>
  tracked(groupId, () => api.patch(`/split/groups/${groupId}/members/${memberId}`, body));

export const removeMember = ({ groupId, memberId, idempotencyKey }) =>
  tracked(groupId, () => api.delete(`/split/groups/${groupId}/members/${memberId}`, withKey(idempotencyKey)));

export const leaveGroup = ({ groupId, idempotencyKey }) =>
  tracked(groupId, () => api.post(`/split/groups/${groupId}/leave`, {}, withKey(idempotencyKey)));

export const transferOwnership = ({ groupId, toMemberId, idempotencyKey }) =>
  tracked(groupId, () => api.post(`/split/groups/${groupId}/transfer-ownership`, { toMemberId }, withKey(idempotencyKey)));

export const createInvite = ({ groupId, memberId }) =>
  tracked(groupId, () => api.post(`/split/groups/${groupId}/members/${memberId}/invite`));

export const revokeInvites = ({ groupId, memberId }) =>
  tracked(groupId, () => api.delete(`/split/groups/${groupId}/members/${memberId}/invite`));

/** Public invite preview: names only, never figures. */
export const previewInvite = (token) => api.get(`/split/invites/${encodeURIComponent(token)}`).then(data);

/** Returns the joined group's view (observed like any group view). */
export const acceptInvite = (token) => tracked(null, () => api.post(`/split/invites/${encodeURIComponent(token)}/accept`));

/** Registered users for the member picker (existing endpoint). */
export const searchUsers = (q, { signal } = {}) =>
  api.get("/users/search", { params: { q }, signal }).then(data);

/* ------------------------------------------------------------------ */
/* Phase 3: preview, expenses, receipts                                */
/* ------------------------------------------------------------------ */

/** Server-side split preview (ADR-011 revised). Never authoritative; 423 while locked. */
export const previewSplit = (body, { signal } = {}) =>
  tracked(body && body.groupId ? String(body.groupId) : null, () => api.post("/split/preview", body, { signal }));

export const listExpenses = ({ groupId, cursor, includeDeleted = false, limit = 20 }) =>
  tracked(groupId, () =>
    api.get(`/split/groups/${groupId}/expenses`, {
      params: { limit, ...(cursor ? { cursor } : {}), ...(includeDeleted ? { includeDeleted: "true" } : {}) },
    })
  );

export const getExpense = ({ groupId, expenseId }) => tracked(groupId, () => api.get(`/split/groups/${groupId}/expenses/${expenseId}`));

export const listRevisions = ({ groupId, expenseId }) =>
  tracked(groupId, () => api.get(`/split/groups/${groupId}/expenses/${expenseId}/revisions`));

export const createExpense = ({ groupId, body, idempotencyKey }) =>
  tracked(groupId, () => api.post(`/split/groups/${groupId}/expenses`, body, withKey(idempotencyKey)));

export const updateExpense = ({ groupId, expenseId, body, idempotencyKey }) =>
  tracked(groupId, () => api.put(`/split/groups/${groupId}/expenses/${expenseId}`, body, withKey(idempotencyKey)));

export const deleteExpense = ({ groupId, expenseId, version, idempotencyKey }) =>
  tracked(groupId, () =>
    api.delete(`/split/groups/${groupId}/expenses/${expenseId}`, { params: { version: String(version) }, ...withKey(idempotencyKey) })
  );

export const restoreExpense = ({ groupId, expenseId, version, idempotencyKey }) =>
  tracked(groupId, () => api.post(`/split/groups/${groupId}/expenses/${expenseId}/restore`, { version }, withKey(idempotencyKey)));

export const uploadReceipt = ({ groupId, expenseId, file, idempotencyKey }) => {
  const form = new FormData();
  form.append("file", file, file.name || "receipt");
  // multipart: the instance default is JSON, which axios would otherwise use to serialize FormData
  return tracked(groupId, () =>
    api.post(`/split/groups/${groupId}/expenses/${expenseId}/receipts`, form, {
      headers: { "Idempotency-Key": idempotencyKey, "Content-Type": "multipart/form-data" },
    })
  );
};

export const removeReceipt = ({ groupId, expenseId, fileId, idempotencyKey }) =>
  tracked(groupId, () => api.delete(`/split/groups/${groupId}/expenses/${expenseId}/receipts/${fileId}`, withKey(idempotencyKey)));

/**
 * Receipt bytes as a Blob (authenticated request; shown via an object
 * URL). Never fetched for a hidden group; bytes that arrive after the
 * group became hidden are dropped (R7: a receipt photo shows amounts).
 */
export const fetchReceipt = async ({ groupId, expenseId, fileId }) => {
  if (financialState.isHidden(groupId)) throw hiddenReceiptError();
  try {
    const response = await api.get(`/split/groups/${groupId}/expenses/${expenseId}/receipts/${fileId}`, { responseType: "blob" });
    if (financialState.isHidden(groupId)) throw hiddenReceiptError();
    return response.data;
  } catch (error) {
    observeError(financialState, { error, groupId });
    throw error;
  }
};

/** Phase 4: verified, sequence-bounded balances (redacted while locked). */
export const getBalances = ({ groupId, view }) =>
  tracked(groupId, () => api.get(`/split/groups/${groupId}/balances`, { params: view ? { view } : {} }));

export const getMemberBalance = ({ groupId, memberId, cursor }) =>
  tracked(groupId, () => api.get(`/split/groups/${groupId}/balances/${memberId}`, { params: cursor ? { cursor } : {} }));

/** Phase 5: settlements (payments, waivers, reversals) and expense dispute flags. */
export const listSettlements = ({ groupId, status, cursor }) =>
  tracked(groupId, () => api.get(`/split/groups/${groupId}/settlements`, { params: { ...(status ? { status } : {}), ...(cursor ? { cursor } : {}) } }));

export const getSettlement = ({ groupId, settlementId }) => tracked(groupId, () => api.get(`/split/groups/${groupId}/settlements/${settlementId}`));

export const listTransitions = ({ groupId, settlementId }) =>
  tracked(groupId, () => api.get(`/split/groups/${groupId}/settlements/${settlementId}/transitions`));

export const recordPayment = ({ groupId, body, idempotencyKey }) =>
  tracked(groupId, () => api.post(`/split/groups/${groupId}/settlements`, body, withKey(idempotencyKey)));

export const recordWaiver = ({ groupId, body, idempotencyKey }) =>
  tracked(groupId, () => api.post(`/split/groups/${groupId}/waivers`, body, withKey(idempotencyKey)));

export const settlementAction = ({ groupId, settlementId, action, body = {}, idempotencyKey }) =>
  tracked(groupId, () => api.post(`/split/groups/${groupId}/settlements/${settlementId}/${action}`, body, withKey(idempotencyKey)));

export const flagExpense = ({ groupId, expenseId, reason }) =>
  tracked(groupId, () => api.post(`/split/groups/${groupId}/expenses/${expenseId}/flag`, { reason }));

export const resolveExpenseFlag = ({ groupId, expenseId, note }) =>
  tracked(groupId, () => api.post(`/split/groups/${groupId}/expenses/${expenseId}/resolve-flag`, { note }));

/** Phase 6: reminders, invite emails, activity, notifications, preferences, deletion check. */
export const emailInvite = ({ groupId, memberId }) => tracked(groupId, () => api.post(`/split/groups/${groupId}/members/${memberId}/invite/email`));

export const getGroupActivity = ({ groupId, cursor }) =>
  tracked(groupId, () => api.get(`/split/groups/${groupId}/activity`, { params: cursor ? { cursor } : {} }));

export const getMyActivity = ({ cursor } = {}) => api.get("/split/activity", { params: cursor ? { cursor } : {} }).then(data);

export const listNotifications = ({ cursor } = {}) => api.get("/split/notifications", { params: cursor ? { cursor } : {} }).then(data);

export const markNotificationsRead = (body) => api.post("/split/notifications/read", body).then(data);

export const getPreferences = () => api.get("/split/preferences").then(data);

export const updatePreferences = (body) => api.patch("/split/preferences", body).then(data);

export const getDeletionCheck = () => api.get("/split/account/deletion-check").then(data);

export const listPendingSettlements = () => api.get("/split/settlements/pending").then(data);

/** Phase 7: overall balances (ADR-026), dashboard, analytics, personal expenses. */
export const getOverallBalances = () => api.get("/split/balances").then(data);
export const getPersonBalance = (key) => api.get(`/split/balances/people/${encodeURIComponent(key)}`).then(data);
export const getDashboardSummary = () => api.get("/split/dashboard/summary").then(data);
export const getSplitHome = () => api.get("/split/dashboard").then(data);
export const getSpending = (params) => api.get("/split/reports/spending", { params }).then(data);
export const listPersonalExpenses = ({ cursor, includeDeleted } = {}) =>
  api.get("/split/personal/expenses", { params: { ...(cursor ? { cursor } : {}), ...(includeDeleted ? { includeDeleted: "true" } : {}) } }).then(data);
export const createPersonalExpense = ({ body, idempotencyKey }) => api.post("/split/personal/expenses", body, withKey(idempotencyKey)).then(data);
export const updatePersonalExpense = ({ id, body, idempotencyKey }) => api.put(`/split/personal/expenses/${id}`, body, withKey(idempotencyKey)).then(data);
export const deletePersonalExpense = ({ id, version, idempotencyKey }) =>
  api.delete(`/split/personal/expenses/${id}`, { params: { version: String(version) }, ...withKey(idempotencyKey) }).then(data);
export const restorePersonalExpense = ({ id, version, idempotencyKey }) => api.post(`/split/personal/expenses/${id}/restore`, { version }, withKey(idempotencyKey)).then(data);
