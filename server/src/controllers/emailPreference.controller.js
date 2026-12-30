const preferences = require("../services/emailPreference.service");
const { appUrl } = require("../services/announcements/emailLayout");

const get = async (req, res) => {
  res.json({ success: true, data: await preferences.getPreferences(req.user.id) });
};

const update = async (req, res) => {
  res.json({ success: true, data: await preferences.updatePreferences(req.user.id, req.body) });
};

const sendCode = async (req, res) => {
  res.json({ success: true, data: await preferences.sendCode(req.user.id) });
};

const confirmCode = async (req, res) => {
  res.json({ success: true, data: await preferences.confirmCode(req.user.id, req.body) });
};

/** One click in the mail app, or the button on the website's page. */
const unsubscribe = async (req, res) => {
  await preferences.unsubscribe(req.params.token);
  res.json({ success: true });
};

/** Opening the link changes nothing: mail scanners open links too. */
const unsubscribePage = (req, res) => {
  const base = appUrl();
  if (!base) return res.status(404).json({ success: false, message: "Route not found" });
  res.set("Cache-Control", "no-store");
  return res.redirect(302, `${base}/unsubscribe#${encodeURIComponent(req.params.token)}`);
};

module.exports = { get, update, sendCode, confirmCode, unsubscribe, unsubscribePage };
