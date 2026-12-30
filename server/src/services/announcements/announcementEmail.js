const sanitizeHtml = require("sanitize-html");

const { toPlainText } = require("../../utils/richText");
const { appUrl, escapeHtml, layout } = require("./emailLayout");

/**
 * The email of an announcement. It is the same for everyone except for the
 * unsubscribe link, which personalize() fills in.
 */
const UNSUBSCRIBE_LINK = "%%UNSUBSCRIBE_LINK%%";

// Gmail cuts off emails over about 102 KB
const MAX_HTML_BYTES = 90 * 1024;

const TEXT_STYLES = {
  p: "margin:0 0 16px;",
  h1: "margin:0 0 16px;font-size:24px;line-height:32px;color:#0f172a;",
  h2: "margin:0 0 12px;font-size:20px;line-height:28px;color:#0f172a;",
  h3: "margin:0 0 12px;font-size:18px;line-height:26px;color:#0f172a;",
  ul: "margin:0 0 16px;padding-left:24px;",
  ol: "margin:0 0 16px;padding-left:24px;",
  li: "margin:0 0 4px;",
  blockquote: "margin:0 0 16px;padding-left:16px;border-left:3px solid #c7d2fe;",
  a: "color:#4f46e5;",
};

/** What sanitizeRichText leaves; a second pass can only take more away. */
const TEXT_TAGS = [
  ...Object.keys(TEXT_STYLES),
  ..."br strong b em i u s span mark".split(" "),
];

/** The text is already sanitized; this adds the inline styles. */
const styleText = (html) =>
  sanitizeHtml(html, {
    allowedTags: TEXT_TAGS,
    allowedAttributes: false,
    transformTags: Object.fromEntries(
      Object.entries(TEXT_STYLES).map(([tag, style]) => [
        tag,
        (tagName, attribs) => ({
          tagName,
          attribs: { ...attribs, style: `${style}${attribs.style ?? ""}` },
        }),
      ])
    ),
  });

const imageBase = () => `${appUrl()}/api/v1/announcements/images`;

const HTML_BLOCKS = {
  heading: ({ text }) =>
    `<h1 style="${TEXT_STYLES.h1}">${escapeHtml(text)}</h1>`,
  text: ({ html }) => styleText(html),
  image: ({ key, alt }) =>
    key
      ? `<p style="margin:0 0 16px;"><img src="${imageBase()}/${key}" alt="${escapeHtml(alt)}" width="552" style="display:block;width:100%;max-width:552px;height:auto;border:0;border-radius:12px;"></p>`
      : "",
  button: ({ label, url }) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;">
<tr><td align="center" bgcolor="#4f46e5" style="border-radius:10px;">
<a href="${escapeHtml(url)}" style="display:inline-block;padding:14px 32px;font-size:16px;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none;">${escapeHtml(label)}</a>
</td></tr>
</table>`,
  divider: () => `<hr style="margin:24px 0;border:0;border-top:1px solid #e2e8f0;">`,
};

const TEXT_BLOCKS = {
  heading: ({ text }) => text,
  text: ({ html }) => toPlainText(html),
  image: ({ alt }) => (alt ? `[${alt}]` : ""),
  button: ({ label, url }) => `${label}: ${url}`,
  divider: () => "---",
};

const WHY = "You get this email because you turned on product updates in Daily Routine.";

/** @returns {{ html, text }} for everyone, before personalize() */
const render = ({ subject, preheader, blocks }) => {
  if (!appUrl()) {
    throw Object.assign(new Error("CLIENT_URL is not a valid web address."), {
      status: 503,
      expose: true,
    });
  }
  const html = layout({
    title: subject,
    preheader,
    width: 600,
    align: "left",
    content: blocks.map((block) => HTML_BLOCKS[block.type](block)).join("\n"),
    footer: `<p style="margin:12px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#64748b;">${WHY}<br><a href="${UNSUBSCRIBE_LINK}" style="color:#64748b;">Unsubscribe</a></p>\n`,
  });
  if (Buffer.byteLength(html) > MAX_HTML_BYTES) {
    throw Object.assign(new Error("This announcement is too long for an email. Shorten the text."), {
      status: 400,
    });
  }
  const text = [
    ...blocks.map((block) => TEXT_BLOCKS[block.type](block)).filter(Boolean),
    "Daily Routine\nPlan • Track • Achieve",
    `${WHY}\nUnsubscribe: ${UNSUBSCRIBE_LINK}`,
  ].join("\n\n");
  return { html, text };
};

/**
 * One person's copy. The link in the email opens a page with a button; the
 * headers let mail apps unsubscribe with one click (RFC 8058). Without a
 * token (previews and tests) the link leads to the page's explanation.
 */
const personalize = ({ html, text }, token = null) => {
  const page = `${appUrl()}/unsubscribe${token ? `#${token}` : ""}`;
  return {
    html: html.replaceAll(UNSUBSCRIBE_LINK, () => page),
    text: text.replaceAll(UNSUBSCRIBE_LINK, () => page),
    ...(token
      ? {
          headers: {
            "List-Unsubscribe": `<${appUrl()}/api/v1/announcements/unsubscribe/${token}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        }
      : {}),
  };
};

module.exports = { render, personalize, imageBase };
