const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );

/** The app's address from CLIENT_URL without a final slash, or null. */
const appUrl = () => {
  try {
    const url = new URL(process.env.CLIENT_URL);
    return ["http:", "https:"].includes(url.protocol)
      ? `${url.origin}${url.pathname.replace(/\/+$/, "")}`
      : null;
  } catch {
    return null;
  }
};

/** Tables and inline styles: what email clients display reliably. */
const layout = ({ title, content, preheader = "", footer = "", width = 480, align = "center" }) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;">
${
  preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheader)}</div>\n`
    : ""
}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:${width}px;background-color:#ffffff;border-radius:16px;font-family:Arial,Helvetica,sans-serif;color:#334155;">
<tr><td align="${align}" style="padding:32px 24px;font-size:16px;line-height:24px;">
${content}
</td></tr>
</table>
<p style="margin:20px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:20px;color:#64748b;"><strong style="color:#4f46e5;">Daily Routine</strong><br>Plan &bull; Track &bull; Achieve</p>
${footer}</td></tr>
</table>
</body>
</html>`;

module.exports = { appUrl, escapeHtml, layout };
