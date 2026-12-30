const express = require("express");

const controller = require("../controllers/resendWebhook.controller");

const router = express.Router();

// The signature covers the exact bytes: this must see them before express.json
router.post("/resend", express.raw({ type: () => true, limit: "256kb" }), controller.receive);

module.exports = router;
