const express = require("express");

const announcementController = require("../controllers/announcement.controller");
const preferenceController = require("../controllers/emailPreference.controller");

/** Used from inside emails, so without signing in. */
const router = express.Router();

router.get("/images/:key", announcementController.showImage);
router.get("/unsubscribe/:token", preferenceController.unsubscribePage);
router.post("/unsubscribe/:token", preferenceController.unsubscribe);

module.exports = router;
