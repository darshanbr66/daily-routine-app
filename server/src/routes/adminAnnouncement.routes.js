const express = require("express");

const controller = require("../controllers/announcement.controller");
const { testEmailLimiter } = require("../middleware/adminRateLimit");
const { receiveImage } = require("../services/announcements/images");

/** Mounted inside admin.routes.js, behind its administrator check. */
const router = express.Router();

router.get("/", controller.list);
router.post("/", controller.create);
router.get("/sending-status", controller.sendingStatus);
router.post("/images", receiveImage, controller.uploadImage);

router.get("/:id", controller.get);
router.patch("/:id", controller.edit);
router.delete("/:id", controller.remove);

router.get("/:id/audience", controller.audience);
router.get("/:id/deliveries", controller.deliveries);

router.post("/:id/preview", controller.preview);
router.post("/:id/test", testEmailLimiter, controller.sendTest);
router.post("/:id/schedule", controller.schedule);
for (const action of ["unschedule", "pause", "resume", "cancel"]) {
  router.post(`/:id/${action}`, controller.change(action));
}

module.exports = router;
