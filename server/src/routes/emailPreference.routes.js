const express = require("express");

const { authenticate } = require("../middleware/auth.middleware");
const { emailCodeLimiter } = require("../middleware/adminRateLimit");
const controller = require("../controllers/emailPreference.controller");

const router = express.Router();

router.use(authenticate);

router.get("/", controller.get);
router.patch("/", controller.update);
router.post("/code", emailCodeLimiter, controller.sendCode);
router.post("/confirm", controller.confirmCode);

module.exports = router;
