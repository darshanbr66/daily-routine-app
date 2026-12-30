/**
 * Check the Resend settings in .env without printing any secret.
 *
 *   node scripts/check-mail.js                 # check the key and sender only
 *   node scripts/check-mail.js --send you@x.y  # also send a test email
 */
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });

const mail = require("../src/config/mail");

const senderDomain = () => (process.env.MAIL_FROM || "").trim().split("@")[1]?.toLowerCase();

const checkDomain = async (domain) => {
  let domains;
  try {
    ({ data: domains = [] } = await mail.resendRequest("GET", "/domains?limit=100"));
  } catch (error) {
    if (error.code !== "restricted_api_key") throw error;
    console.log("API key: accepted, for sending only. Check the domain's status in the Resend dashboard.");
    return;
  }
  console.log("API key: accepted");
  const found = domains.find(({ name }) => name === domain);
  console.log(`Sender domain in Resend: ${found ? found.status : "NOT ADDED"}`);
  if (found?.status !== "verified") process.exitCode = 1;
};

const main = async () => {
  const domain = senderDomain();
  console.log({
    apiKey: process.env.RESEND_API_KEY ? "(set)" : "(not set)",
    senderDomain: domain || "(MAIL_FROM not set)",
    senderName: process.env.MAIL_FROM_NAME || "(not set)",
    replyTo: process.env.MAIL_REPLY_TO ? "(set)" : "(not set)",
    clientUrl: process.env.CLIENT_URL || "(not set)",
  });
  if (!process.env.RESEND_API_KEY || !domain) {
    throw new Error("RESEND_API_KEY and MAIL_FROM are required.");
  }

  if (domain === "resend.dev") {
    console.log("Note: resend.dev is Resend's test sender. It only delivers to the Resend account's own address.");
  }
  await checkDomain(domain);

  const sendIndex = process.argv.indexOf("--send");
  if (sendIndex !== -1) {
    const to = process.argv[sendIndex + 1];
    if (!to) throw new Error("Give an address after --send.");
    const { id } = await mail.sendEmail({
      to,
      subject: "Daily Routine: test email",
      html: "<p>Email from Daily Routine is working.</p>",
    });
    console.log("Test email accepted by Resend:", id);
  }
};

main().catch((error) => {
  console.error("FAILED:", mail.describeMailError(error));
  process.exitCode = 1;
});
