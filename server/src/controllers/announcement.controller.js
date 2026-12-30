const announcements = require("../services/announcements/announcement.service");
const images = require("../services/announcements/images");
const sendingGate = require("../services/announcements/sendingGate");
const { objectId, search } = require("../validators/admin.validator");
const {
  parseAnnouncementList,
  parseDeliveryList,
  parseDraft,
  parseSchedule,
} = require("../validators/announcement.validator");
const { paginated } = require("../utils/paginated");

const idOf = (req) => objectId(req.params.id, "announcement");

const list = async (req, res) => {
  const query = parseAnnouncementList(req.query);
  const { items, total } = await announcements.list(query);
  res.json(paginated(items, total, query));
};

const sendingStatus = (req, res) => {
  res.json({ success: true, data: sendingGate.status() });
};

const create = async (req, res) => {
  const data = await announcements.create(req.user.id, parseDraft(req.body));
  res.status(201).json({ success: true, data });
};

const get = async (req, res) => {
  res.json({ success: true, data: await announcements.get(idOf(req)) });
};

const edit = async (req, res) => {
  const data = await announcements.edit(req.user.id, idOf(req), parseDraft(req.body));
  res.json({ success: true, data });
};

const remove = async (req, res) => {
  await announcements.remove(req.user.id, idOf(req));
  res.json({ success: true });
};

const preview = async (req, res) => {
  res.json({ success: true, data: await announcements.preview(idOf(req)) });
};

const sendTest = async (req, res) => {
  await announcements.sendTest(req.user.id, idOf(req));
  res.json({ success: true });
};

const audience = async (req, res) => {
  res.json({
    success: true,
    data: await announcements.getAudience(idOf(req), search(req.query)),
  });
};

const schedule = async (req, res) => {
  const scheduledAt = parseSchedule(req.body, new Date());
  const data = await announcements.schedule(req.user.id, idOf(req), scheduledAt);
  res.json({ success: true, data });
};

/** unschedule, pause, resume and cancel */
const change = (action) => async (req, res) => {
  res.json({ success: true, data: await announcements[action](req.user.id, idOf(req)) });
};

const deliveries = async (req, res) => {
  const query = parseDeliveryList(req.query);
  const { items, total } = await announcements.listDeliveries(idOf(req), query);
  res.json(paginated(items, total, query));
};

const uploadImage = async (req, res) => {
  res.status(201).json({ success: true, data: { key: await images.saveImage(req.file) } });
};

/** Public: shown inside emails, on any site. */
const showImage = async (req, res, next) => {
  const image = await images.openImage(req.params.key);
  if (!image) return res.status(404).json({ success: false, message: "Image not found." });
  res.set({
    "Content-Type": image.contentType,
    "Content-Length": String(image.length),
    "Cache-Control": "public, max-age=31536000, immutable",
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  return image.stream.on("error", next).pipe(res);
};

module.exports = {
  list,
  sendingStatus,
  create,
  get,
  edit,
  remove,
  preview,
  sendTest,
  audience,
  schedule,
  change,
  deliveries,
  uploadImage,
  showImage,
};
