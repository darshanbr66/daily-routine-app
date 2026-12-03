import axios from "axios";

import api from "@/api/axios";
import { tokenService } from "@/api/token.service";

/* ----------------------- Authenticated (owner) ----------------------- */

export const getShareForNote = async (noteId) => {
  const response = await api.get(`/shares/note/${noteId}`);
  return response.data;
};

export const upsertShare = async (data) => {
  const response = await api.post("/shares", data);
  return response.data;
};

export const deleteShare = async (shareId) => {
  const response = await api.delete(`/shares/${shareId}`);
  return response.data;
};

export const getSentShares = async () => {
  const response = await api.get("/shares/sent");
  return response.data;
};

export const getReceivedShares = async () => {
  const response = await api.get("/shares/received");
  return response.data;
};

/* --------------------------- Public link ----------------------------- */

/**
 * Separate client WITHOUT the auth interceptor, so public pages
 * never trigger a token refresh or a redirect to /login.
 * A login token is attached when present (lets app recipients in).
 */
const publicApi = axios.create({
  baseURL: import.meta.env.VITE_API_URL,
  withCredentials: true,
});

const viewerKey = (token) => `shareViewer:${token}`;

export const getViewerToken = (token) => {
  try {
    return localStorage.getItem(viewerKey(token));
  } catch {
    return null;
  }
};

export const setViewerToken = (token, viewerToken) => {
  try {
    localStorage.setItem(viewerKey(token), viewerToken);
  } catch {
    // storage unavailable — access lasts for this page only
  }
};

const publicHeaders = (token, extra = {}) => {
  const headers = { ...extra };

  const accessToken = tokenService.getAccessToken();
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const viewerToken = getViewerToken(token);
  if (viewerToken) {
    headers["x-share-viewer"] = viewerToken;
  }

  return headers;
};

export const getPublicShare = async (token) => {
  const response = await publicApi.get(`/shares/public/${token}`, {
    headers: publicHeaders(token),
  });
  return response.data;
};

export const requestShareCode = async ({ token, email }) => {
  const response = await publicApi.post(
    `/shares/public/${token}/request-code`,
    { email }
  );
  return response.data;
};

export const verifyShareCode = async ({ token, email, code }) => {
  const response = await publicApi.post(
    `/shares/public/${token}/verify`,
    { email, code }
  );
  return response.data;
};

export const fetchPublicAttachment = async ({ token, fileId }) => {
  const response = await publicApi.get(
    `/shares/public/${token}/attachments/${fileId}`,
    {
      headers: publicHeaders(token),
      responseType: "blob",
    }
  );
  return response.data;
};

/* --------------------- Collaborators (owner/editors) ----------------- */

/**
 * Editing and history need a signed-in account, so these go through the
 * authenticated client (token refresh included). The server checks the
 * link, the account and its role on every request.
 */
const sharePath = (token, rest = "") =>
  `/shares/public/${encodeURIComponent(token)}${rest}`;

const MULTIPART = { headers: { "Content-Type": "multipart/form-data" } };

const fileForm = (file) => {
  const formData = new FormData();
  formData.append("file", file);
  return formData;
};

/** baseRevision: the revision the edit started from (409 if stale) */
export const updateSharedNote = async ({
  token,
  title,
  content,
  baseRevision,
}) => {
  const response = await api.patch(sharePath(token, "/note"), {
    title,
    content,
    baseRevision,
  });
  return response.data;
};

export const uploadSharedAttachment = async ({ token, file }) => {
  const response = await api.post(
    sharePath(token, "/attachments"),
    fileForm(file),
    MULTIPART
  );
  return response.data;
};

export const replaceSharedAttachment = async ({ token, fileId, file }) => {
  const response = await api.put(
    sharePath(token, `/attachments/${fileId}`),
    fileForm(file),
    MULTIPART
  );
  return response.data;
};

export const deleteSharedAttachment = async ({ token, fileId }) => {
  const response = await api.delete(
    sharePath(token, `/attachments/${fileId}`)
  );
  return response.data;
};

export const getShareActivity = async ({ token, cursor, limit = 20 }) => {
  const response = await api.get(sharePath(token, "/activity"), {
    params: { cursor: cursor || undefined, limit },
  });
  return response.data;
};

export const getShareVersions = async (token) => {
  const response = await api.get(sharePath(token, "/versions"));
  return response.data;
};

export const getShareVersion = async ({ token, revision }) => {
  const response = await api.get(sharePath(token, `/versions/${revision}`));
  return response.data;
};

export const restoreShareVersion = async ({ token, revision, baseRevision }) => {
  const response = await api.post(
    sharePath(token, `/versions/${revision}/restore`),
    { baseRevision }
  );
  return response.data;
};

/* --------------------------- User search ----------------------------- */

export const searchUsers = async (q, { signal } = {}) => {
  const response = await api.get("/users/search", {
    params: { q },
    signal,
  });
  return response.data;
};
