import api from "@/api/axios";

const BASE = "/admin/announcements";

const page = ({ data }) => ({ items: data.data, pagination: data.pagination });
const content = ({ data }) => data.data;

export const getSendingStatus = () => api.get(`${BASE}/sending-status`).then(content);

export const getAnnouncements = (params) => api.get(BASE, { params }).then(page);

export const getAnnouncement = (id) => api.get(`${BASE}/${id}`).then(content);

/** Creates a draft without an id, changes it with one. */
export const saveAnnouncement = ({ id, ...draft }) =>
  (id ? api.patch(`${BASE}/${id}`, draft) : api.post(BASE, draft)).then(content);

export const deleteAnnouncement = (id) => api.delete(`${BASE}/${id}`);

export const getAudience = (id, search) =>
  api.get(`${BASE}/${id}/audience`, { params: { search } }).then(content);

export const getDeliveries = (id, params) =>
  api.get(`${BASE}/${id}/deliveries`, { params }).then(page);

/** schedule, unschedule, pause, resume, cancel or test */
export const runAnnouncementAction = ({ id, action, body = {} }) =>
  api.post(`${BASE}/${id}/${action}`, body).then(content);

/** Where the API shows uploaded images to this page. */
export const imageUrl = (key) =>
  new URL(
    `${import.meta.env.VITE_API_URL.replace(/\/+$/, "")}/announcements/images/${key}`,
    window.location.origin
  ).href;

/** The email as it will be sent, with images from where this page finds them. */
export const getPreview = async (id) => {
  const { imageBase, html, subject } = await api.post(`${BASE}/${id}/preview`).then(content);
  return { subject, html: html.replaceAll(`${imageBase}/`, imageUrl("")) };
};

export const uploadAnnouncementImage = (file) => {
  const form = new FormData();
  form.append("file", file);
  return api
    .post(`${BASE}/images`, form, { headers: { "Content-Type": "multipart/form-data" } })
    .then(content);
};
