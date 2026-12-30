const { escapeHtml, layout } = require("./announcements/emailLayout");

/** The code that confirms the account's address for product updates. */
const confirmationEmail = ({ firstName, code, minutes }) => ({
  subject: "Confirm your email for product updates",
  html: layout({
    title: "Confirm your email",
    content: `<h1 style="margin:0 0 20px;font-size:22px;line-height:28px;color:#0f172a;">Confirm your email</h1>
<p style="margin:0 0 4px;">Hello ${escapeHtml(firstName)},</p>
<p style="margin:0 0 20px;">Enter this code in Settings to receive product updates here.</p>
<p style="margin:0 0 20px;font-size:32px;line-height:40px;font-weight:bold;letter-spacing:6px;color:#4f46e5;">${code}</p>
<p style="margin:0;font-size:14px;line-height:20px;color:#64748b;">It expires in ${minutes} minutes. If you didn't ask for it, you can ignore this email.</p>`,
  }),
  text: `Hello ${firstName},\n\nYour code for product updates is ${code}. It expires in ${minutes} minutes.\n\nIf you didn't ask for it, you can ignore this email.`,
});

module.exports = { confirmationEmail };
