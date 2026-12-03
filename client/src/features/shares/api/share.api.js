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

/* ------------------------ Editor (edit links) ------------------------ */

export const updateSharedNote = async ({ token, title, content }) => {
  const response = await publicApi.patch(
    `/shares/public/${token}/note`,
    { title, content },
    { headers: publicHeaders(token) }
  );
  return response.data;
};

export const uploadSharedAttachment = async ({ token, file }) => {
  const formData = new FormData();
  formData.append("file", file);

  const response = await publicApi.post(
    `/shares/public/${token}/attachments`,
    formData,
    { headers: publicHeaders(token) }
  );
  return response.data;
};

export const deleteSharedAttachment = async ({ token, fileId }) => {
  const response = await publicApi.delete(
    `/shares/public/${token}/attachments/${fileId}`,
    { headers: publicHeaders(token) }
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
