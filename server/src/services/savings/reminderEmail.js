const challenge = require("./challenge");

const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );

const numbers = new Intl.NumberFormat("en-IN");
const formatAmount = (amount) => numbers.format(amount);

/** "2027-02-25" → "25-02-2027", as on the chart. */
const formatDate = (date) => date.split("-").reverse().join("-");

/** The app's address from CLIENT_URL, or null if it is missing or wrong. */
const appUrl = () => {
  try {
    const url = new URL(process.env.CLIENT_URL);
    return ["http:", "https:"].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
};

/**
 * Where OPEN MY SAVINGS goes. It names a page and a year, never a user or
 * a token: whoever opens it signs in and sees their own savings.
 */
const savingsUrl = (year) => {
  const base = appUrl();
  if (!base) throw new Error("CLIENT_URL is not a valid web address.");
  if (!(year >= challenge.MIN_YEAR && year <= challenge.MAX_YEAR)) {
    throw new Error("The challenge year is not supported.");
  }
  const path = base.pathname.replace(/\/+$/, "");
  return `${base.origin}${path}/dashboard/savings?year=${year}`;
};

/**
 * Where Copy code goes: emails can't run scripts, so a page does the
 * copying. The ticket is in the fragment, which browsers never send to a
 * server or in a Referer; the code itself is never in the address.
 */
const copyCodeUrl = (ticket) => {
  const base = appUrl();
  if (!base) return null;
  const path = base.pathname.replace(/\/+$/, "");
  return `${base.origin}${path}/copy-code#${ticket}`;
};

/** Tables and inline styles: what email clients display reliably. */
const layout = (title, content) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background-color:#ffffff;border-radius:16px;font-family:Arial,Helvetica,sans-serif;color:#334155;">
<tr><td align="center" style="padding:32px 24px;font-size:16px;line-height:24px;">
${content}
</td></tr>
</table>
<p style="margin:20px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:20px;color:#64748b;"><strong style="color:#4f46e5;">Daily Routine</strong><br>Plan &bull; Track &bull; Achieve</p>
</td></tr>
</table>
</body>
</html>`;

/**
 * The reminder for one day. `alreadyFunded` is what Extra Savings has put
 * into the day; `hasProgress` is whether anything is saved this year.
 */
const reminderEmail = ({
  firstName,
  year,
  day,
  start,
  alreadyFunded,
  hasProgress,
}) => {
  const { date, amount } = challenge.dayDetails(year, day, start);
  const url = savingsUrl(year);
  const encouragement = hasProgress
    ? "You've already made progress towards your savings goal. Keep going, one day at a time!"
    : "Every savings goal starts with a single day. Today is a great day to begin!";
  const remaining =
    alreadyFunded > 0
      ? `${formatAmount(alreadyFunded)} already added, ${formatAmount(amount - alreadyFunded)} to go`
      : null;

  return {
    subject: `Your Savings Reminder – Day ${day}`,
    html: layout(
      "Your savings reminder",
      `<h1 style="margin:0 0 20px;font-size:22px;line-height:28px;color:#0f172a;">Your savings journey continues!</h1>
<p style="margin:0 0 4px;">Hello ${escapeHtml(firstName)},</p>
<p style="margin:0 0 20px;">Your next savings entry is waiting.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#eef2ff;border-radius:12px;">
<tr><td align="center" style="padding:20px 16px;">
<p style="margin:0;font-size:14px;line-height:20px;color:#64748b;">${year}</p>
<p style="margin:4px 0;font-size:18px;line-height:24px;font-weight:bold;color:#0f172a;">Day ${day}</p>
<p style="margin:0;font-size:36px;line-height:44px;font-weight:bold;color:#4f46e5;">${formatAmount(amount)}</p>
<p style="margin:4px 0 0;font-size:14px;line-height:20px;color:#64748b;">${formatDate(date)}</p>${
        remaining
          ? `\n<p style="margin:8px 0 0;font-size:14px;line-height:20px;">${remaining}</p>`
          : ""
      }
</td></tr>
</table>
<p style="margin:20px 0 24px;">${encouragement}</p>
<table role="presentation" cellpadding="0" cellspacing="0">
<tr><td align="center" bgcolor="#4f46e5" style="border-radius:10px;">
<a href="${escapeHtml(url)}" style="display:inline-block;padding:14px 32px;font-size:16px;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none;">OPEN MY SAVINGS</a>
</td></tr>
</table>`
    ),
    text: [
      "Your savings journey continues!",
      `Hello ${firstName},`,
      "Your next savings entry is waiting.",
      `${year}\nDay ${day}\nAmount: ${formatAmount(amount)}\n${formatDate(date)}${remaining ? `\n${remaining}` : ""}`,
      encouragement,
      `Open my savings: ${url}`,
      "Daily Routine\nPlan • Track • Achieve",
    ].join("\n\n"),
  };
};

/**
 * The code that confirms the account's address for reminders. `copyUrl`
 * is null without a valid CLIENT_URL: the email then has no button.
 */
const confirmationEmail = ({ firstName, code, minutes, copyUrl = null }) => ({
  subject: "Confirm your email for savings reminders",
  html: layout(
    "Confirm your email",
    `<h1 style="margin:0 0 20px;font-size:22px;line-height:28px;color:#0f172a;">Confirm your email</h1>
<p style="margin:0 0 4px;">Hello ${escapeHtml(firstName)},</p>
<p style="margin:0 0 20px;">Enter this code in Savings to receive your reminders here.</p>
<p style="margin:0 0 20px;font-size:32px;line-height:40px;font-weight:bold;letter-spacing:6px;color:#4f46e5;-webkit-user-select:all;user-select:all;">${code}</p>
${
  copyUrl
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px;">
<tr><td align="center" bgcolor="#4f46e5" style="border-radius:10px;">
<a href="${escapeHtml(copyUrl)}" style="display:inline-block;padding:14px 32px;font-size:16px;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none;">Copy Code</a>
</td></tr>
</table>
`
    : ""
}<p style="margin:0;font-size:14px;line-height:20px;color:#64748b;">It expires in ${minutes} minutes. If you didn't ask for it, you can ignore this email.</p>`
  ),
  text: `Hello ${firstName},\n\nYour code for savings reminders is ${code}. It expires in ${minutes} minutes.\n\nIf you didn't ask for it, you can ignore this email.`,
});

module.exports = {
  appUrl,
  savingsUrl,
  copyCodeUrl,
  reminderEmail,
  confirmationEmail,
};
