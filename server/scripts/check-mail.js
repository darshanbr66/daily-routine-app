/**
 * Check the email settings in .env without printing any secret.
 *
 *   node scripts/check-mail.js                 # connect + log in only
 *   node scripts/check-mail.js --send you@x.y  # also send a test email
 *
 * Prints the host, port, TLS mode, what kind of credential is set and
 * the sender's domain, then the provider's answer (error code and reply).
 */
require("dotenv").config({ quiet: true });

const nodemailer = require("nodemailer");
const mail = require("../src/config/mail");

const credentialKind = (pass = "") => {
  if (!pass) return "(not set)";
  if (pass.startsWith("re_")) return "Resend API key (re_...)";
  if (pass.startsWith("xsmtpsib-")) return "Brevo SMTP key (xsmtpsib-...)";
  if (pass.startsWith("xkeysib-")) return "Brevo API key (xkeysib-...): not accepted for SMTP, use an SMTP key";
  return "other password";
};

const main = async () => {
  const options = mail.transportOptions();
  const from = process.env.MAIL_FROM || "";
  const user = process.env.SMTP_USER || "";

  console.log({
    host: options.host || "(not set)",
    port: options.port || "(not set)",
    tls: options.secure ? "implicit TLS" : "STARTTLS",
    user: user ? (user.includes("@") ? `***@${user.split("@")[1]}` : user === "resend" ? "resend" : "(set)") : "(not set)",
    password: credentialKind(process.env.SMTP_PASS),
    senderDomain: from.split("@")[1] || "(MAIL_FROM not set)",
    clientUrl: process.env.CLIENT_URL || "(not set)",
  });

  if (/@(gmail|yahoo|outlook|hotmail)\./i.test(from)) {
    console.log(
      "Note: a free-mail sender (e.g. gmail.com) can't be verified with Resend and is often rejected or sent to spam by other providers. Use an address on your own domain."
    );
  }

  const transport = nodemailer.createTransport(options);
  await transport.verify();
  console.log("Connection and login: OK");

  const sendIndex = process.argv.indexOf("--send");
  if (sendIndex !== -1) {
    const to = process.argv[sendIndex + 1];
    if (!to) throw new Error("Give an address after --send.");
    const info = await mail.sendEmail({
      to,
      subject: "Daily Routine: test email",
      html: "<p>Email from Daily Routine is working.</p>",
    });
    console.log("Test email accepted by the provider:", info.response);
  }
};

main().catch((error) => {
  console.error("FAILED:", mail.describeMailError(error));
  process.exit(1);
});
