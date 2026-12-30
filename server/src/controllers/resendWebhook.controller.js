const webhook = require("../services/announcements/webhook");

/** An error answer makes Resend send the event again later. */
const receive = async (req, res) => {
  await webhook.handle(webhook.verify(req.body, req.headers));
  res.json({ success: true });
};

module.exports = { receive };
