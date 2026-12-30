import api from "@/api/axios";

const content = ({ data }) => data.data;

export const getEmailPreferences = () => api.get("/email-preferences").then(content);

export const updateEmailPreferences = (changes) =>
  api.patch("/email-preferences", changes).then(content);

export const sendEmailCode = () => api.post("/email-preferences/code").then(content);

export const confirmEmailCode = (code) =>
  api.post("/email-preferences/confirm", { code }).then(content);

/** With the token from an announcement's link; needs no sign-in. */
export const unsubscribe = (token) =>
  api.post(`/announcements/unsubscribe/${encodeURIComponent(token)}`);
