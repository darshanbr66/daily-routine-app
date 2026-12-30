const { isRichText, sanitizeRichText, toPlainText } = require("../../utils/richText");

/**
 * An announcement's content is a list of blocks:
 *   { type: "heading", text }
 *   { type: "text", html }          what the app's text editor produces
 *   { type: "image", key, alt }     key of an uploaded image (images.js)
 *   { type: "button", label, url }  https only
 *   { type: "divider" }
 */
const MAX_SUBJECT = 150;
const MAX_PREHEADER = 200;
const MAX_BLOCKS = 50;
const MAX_TEXT = 20_000;
const MAX_LINE = 200;
const MAX_URL = 2000;
const IMAGE_KEY_RE = /^[A-Za-z0-9_-]{32}$/;

const invalid = (message) => Object.assign(new Error(message), { status: 400 });

/** One line of text; missing means empty. */
const line = (value, max, name) => {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw invalid(`${name} must be text.`);
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length > max) throw invalid(`${name} can have up to ${max} characters.`);
  return cleaned;
};

const buttonUrl = (value) => {
  const text = line(value, MAX_URL, "A button's link");
  if (!text) return "";
  let url;
  try {
    url = new URL(text);
  } catch {
    throw invalid("A button's link must be a full address, such as https://example.com.");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw invalid("A button's link must start with https://.");
  }
  return url.href;
};

const richText = (value) => {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") throw invalid("Text must be text.");
  if (value.length > MAX_TEXT) throw invalid(`A text block can have up to ${MAX_TEXT} characters.`);
  // Anything else is escaped as plain text
  const html = isRichText(value) ? value : `<p>${value.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`;
  const clean = sanitizeRichText(html).trim();
  return toPlainText(clean) ? clean : "";
};

const CLEANERS = {
  heading: ({ text }) => ({ text: line(text, MAX_LINE, "A heading") }),
  text: ({ html }) => ({ html: richText(html) }),
  image: ({ key, alt }) => {
    const image = line(key, 100, "An image");
    if (image && !IMAGE_KEY_RE.test(image)) throw invalid("An image is not valid. Upload it again.");
    return { key: image, alt: line(alt, MAX_LINE, "An image description") };
  },
  button: ({ label, url }) => ({ label: line(label, 60, "A button's text"), url: buttonUrl(url) }),
  divider: () => ({}),
};

const cleanBlock = (block) => {
  const clean = Object.hasOwn(CLEANERS, block?.type) ? CLEANERS[block.type] : null;
  if (!clean) throw invalid("The content has a block of an unknown kind.");
  return { type: block.type, ...clean(block) };
};

/** Safe to store and show; may still be incomplete. */
const cleanContent = ({ subject, preheader, blocks = [] }) => {
  if (!Array.isArray(blocks)) throw invalid("The content is not valid.");
  if (blocks.length > MAX_BLOCKS) throw invalid(`Use up to ${MAX_BLOCKS} blocks.`);
  return {
    subject: line(subject, MAX_SUBJECT, "The subject"),
    preheader: line(preheader, MAX_PREHEADER, "The preview line"),
    blocks: blocks.map(cleanBlock),
  };
};

const PROBLEMS = {
  heading: (block) => !block.text && "a heading is empty",
  text: (block) => !block.html && "a text block is empty",
  image: (block) =>
    (!block.key && "an image is missing") || (!block.alt && "an image has no description"),
  button: (block) =>
    (!block.label && "a button has no text") || (!block.url && "a button has no link"),
  divider: () => false,
};

/** Throws what is still missing before the announcement can be sent. */
const assertComplete = ({ subject, blocks }) => {
  if (!subject) throw invalid("Add a subject first.");
  if (!blocks.some(({ type }) => type !== "divider")) throw invalid("Add some content first.");
  for (const [index, block] of blocks.entries()) {
    const problem = PROBLEMS[block.type](block);
    if (problem) throw invalid(`Block ${index + 1} isn't finished: ${problem}.`);
  }
};

module.exports = { cleanContent, assertComplete, IMAGE_KEY_RE };
