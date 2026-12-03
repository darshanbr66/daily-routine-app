const sanitizeHtml = require("sanitize-html");

/**
 * Note content is either:
 *   - rich text: HTML from the editor, always starting with a block tag
 *   - plain text: notes written before the rich-text editor existed
 * Keep this test in sync with client/src/lib/richText.js.
 */
const RICH_TEXT_RE = /^\s*<(p|h[1-6]|ul|ol|blockquote)[\s>]/i;

// Large enough for long formatted notes; stops abuse of the field
const MAX_CONTENT_LENGTH = 100_000;

const isRichText = (value) =>
  typeof value === "string" && RICH_TEXT_RE.test(value);

const COLOR_VALUE =
  /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*(,\s*(0|1|0?\.\d+)\s*)?\)|inherit)$/i;

const ALIGN_VALUE = /^(left|right|center|justify)$/i;

/**
 * Only what the editor toolbar can produce. Anything else — scripts,
 * iframes, images, event handlers, classes, unknown styles — is dropped.
 */
const SANITIZE_OPTIONS = {
  allowedTags: [
    "p",
    "br",
    "h1",
    "h2",
    "h3",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "ul",
    "ol",
    "li",
    "blockquote",
    "a",
    "span",
    "mark",
  ],
  allowedAttributes: {
    a: ["href", "target", "rel"],
    span: ["style"],
    mark: ["style"],
    p: ["style"],
    h1: ["style"],
    h2: ["style"],
    h3: ["style"],
  },
  allowedStyles: {
    "*": {
      color: [COLOR_VALUE],
      "background-color": [COLOR_VALUE],
      "text-align": [ALIGN_VALUE],
    },
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  transformTags: {
    // Links always open in a new tab without access to this page
    a: (tagName, attribs) => ({
      tagName: "a",
      attribs: {
        ...(attribs.href ? { href: attribs.href } : {}),
        target: "_blank",
        rel: "noopener noreferrer nofollow",
      },
    }),
  },
};

const sanitizeRichText = (html) => sanitizeHtml(html, SANITIZE_OPTIONS);

const ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  nbsp: " ",
};

const decodeEntities = (text) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (match, code) => {
    if (code[0] === "#") {
      const n =
        code[1] === "x" || code[1] === "X"
          ? parseInt(code.slice(2), 16)
          : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000
        ? String.fromCodePoint(n)
        : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });

/**
 * Text-only version of a note (for previews). Plain-text notes are
 * returned unchanged.
 */
const toPlainText = (content = "") => {
  if (!isRichText(content)) return content || "";

  const withBreaks = content.replace(
    /<(br\s*\/?|\/p|\/h[1-6]|\/li|\/blockquote)>/gi,
    "$&\n"
  );

  return decodeEntities(
    sanitizeHtml(withBreaks, { allowedTags: [], allowedAttributes: {} })
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

const httpError = (status, message) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

/**
 * Validate and clean note content before saving.
 * Returns undefined when content wasn't sent (leave it unchanged).
 */
const normalizeNoteContent = (raw) => {
  if (raw === undefined) return undefined;

  const value = String(raw ?? "").trim();

  if (value.length > MAX_CONTENT_LENGTH) {
    throw httpError(400, "Note content is too long.");
  }

  // Legacy/plain text is stored as typed; it is always rendered as text
  if (!isRichText(value)) return value;

  const clean = sanitizeRichText(value).trim();

  return toPlainText(clean) ? clean : "";
};

module.exports = {
  MAX_CONTENT_LENGTH,
  isRichText,
  sanitizeRichText,
  toPlainText,
  normalizeNoteContent,
};
