import DOMPurify from "dompurify";

/**
 * Note content is either rich text (HTML from the editor, always starting
 * with a block tag) or plain text from before the editor existed.
 * Keep this test in sync with server/src/utils/richText.js.
 */
const RICH_TEXT_RE = /^\s*<(p|h[1-6]|ul|ol|blockquote)[\s>]/i;

export const MAX_NOTE_CONTENT_LENGTH = 100_000;

export const isRichText = (value) =>
  typeof value === "string" && RICH_TEXT_RE.test(value);

const escapeHtml = (text) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** Plain text -> paragraphs, so old notes open correctly in the editor. */
export const plainTextToHtml = (text = "") =>
  text
    .split(/\r?\n/)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join("");

export const toEditorHtml = (content = "") =>
  isRichText(content) ? sanitizeRichText(content) : plainTextToHtml(content);

/* ----------------------------- Sanitizing ----------------------------- */

const COLOR_VALUE =
  /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*(,\s*(0|1|0?\.\d+)\s*)?\)|inherit)$/i;

const ALLOWED_STYLES = {
  color: COLOR_VALUE,
  "background-color": COLOR_VALUE,
  "text-align": /^(left|right|center|justify)$/i,
};

const SAFE_HREF = /^(https?:|mailto:)/i;

const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    "p", "br", "h1", "h2", "h3", "strong", "b", "em", "i", "u", "s",
    "ul", "ol", "li", "blockquote", "a", "span", "mark",
  ],
  ALLOWED_ATTR: ["href", "target", "rel", "style"],
  ALLOW_DATA_ATTR: false,
};

let hooksInstalled = false;

const installHooks = () => {
  if (hooksInstalled) return;
  hooksInstalled = true;

  // Keep only the few style properties the editor produces
  DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
    if (data.attrName !== "style") return;

    const kept = [];
    for (const name of Object.keys(ALLOWED_STYLES)) {
      const value = node.style?.getPropertyValue(name)?.trim();
      if (value && ALLOWED_STYLES[name].test(value)) {
        kept.push(`${name}: ${value}`);
      }
    }

    if (kept.length) {
      data.attrValue = kept.join("; ");
    } else {
      data.keepAttr = false;
    }
  });

  // Links: http(s)/mailto only, always a new tab without opener access
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName !== "A") return;

    const href = node.getAttribute("href");
    if (href && !SAFE_HREF.test(href.trim())) {
      node.removeAttribute("href");
    }
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer nofollow");
  });
};

export const sanitizeRichText = (html = "") => {
  installHooks();
  return DOMPurify.sanitize(html, PURIFY_CONFIG);
};

/* ----------------------------- Plain text ----------------------------- */

/** Text-only version of a note, for card previews. */
export const toPlainText = (content = "") => {
  if (!isRichText(content)) return content || "";

  const doc = new DOMParser().parseFromString(
    sanitizeRichText(content),
    "text/html"
  );

  doc.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
  doc
    .querySelectorAll("p, h1, h2, h3, li, blockquote")
    .forEach((el) => el.append("\n"));

  return (doc.body.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
};

/** Normalize safe link input: add https:// when no scheme was typed. */
export const normalizeLinkHref = (raw = "") => {
  const value = raw.trim();
  if (!value) return "";
  if (SAFE_HREF.test(value)) return value;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return null; // other scheme
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return `mailto:${value}`;
  return `https://${value}`;
};
