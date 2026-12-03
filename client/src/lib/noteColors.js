/**
 * Readable colours for anything painted with a note's background colour.
 *
 * Note colours are free-form (any value from a colour picker), so the
 * text colours are calculated from WCAG 2.x relative luminance instead of
 * a fixed list. Every text colour returned here has at least 4.5:1
 * contrast against the surface it sits on (WCAG AA for normal text).
 */

export const AA_TEXT = 4.5;
// WCAG minimum for large text and non-text UI (icons)
export const AA_NON_TEXT = 3;

const WHITE = { r: 255, g: 255, b: 255 };
const BLACK = { r: 0, g: 0, b: 0 };
const SLATE_900 = { r: 15, g: 23, b: 42 };
const SLATE_700 = { r: 51, g: 65, b: 85 };
const SLATE_600 = { r: 71, g: 85, b: 105 };
const SLATE_500 = { r: 100, g: 116, b: 139 };
const INDIGO_700 = { r: 67, g: 56, b: 202 };
const AMBER_500 = { r: 245, g: 158, b: 11 };
const DEFAULT_HIGHLIGHT = { r: 254, g: 240, b: 138 }; // #fef08a

/** "#abc", "#aabbcc", "#aabbccdd", "rgb(…)", "rgba(…)" -> {r,g,b} | null */
export const parseColor = (value) => {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();

  let m = v.match(/^#([0-9a-f]{3,4})$/);
  if (m) {
    const [r, g, b] = m[1].split("").map((c) => parseInt(c + c, 16));
    return { r, g, b };
  }

  m = v.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/);
  if (m) {
    return {
      r: parseInt(m[1].slice(0, 2), 16),
      g: parseInt(m[1].slice(2, 4), 16),
      b: parseInt(m[1].slice(4, 6), 16),
    };
  }

  m = v.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/);
  if (m) {
    const [r, g, b] = m.slice(1, 4).map((n) => Math.min(255, Number(n)));
    return { r, g, b };
  }

  return null;
};

const toHex = ({ r, g, b }) =>
  "#" +
  [r, g, b]
    .map((n) => Math.round(n).toString(16).padStart(2, "0"))
    .join("");

/** WCAG 2.x relative luminance (0 = black, 1 = white). */
export const relativeLuminance = ({ r, g, b }) => {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};

/** WCAG contrast ratio between two opaque colours (1–21). */
export const contrastRatio = (a, b) => {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

/**
 * fg drawn at `alpha` opacity over bg, as an opaque colour. Rounded to
 * whole channels so the colour that is checked is exactly the one output.
 */
export const mix = (fg, bg, alpha) => ({
  r: Math.round(fg.r * alpha + bg.r * (1 - alpha)),
  g: Math.round(fg.g * alpha + bg.g * (1 - alpha)),
  b: Math.round(fg.b * alpha + bg.b * (1 - alpha)),
});

/**
 * First candidate that reaches `min` contrast on `bg`; otherwise black or
 * white, whichever is stronger (one of them always reaches 4.5:1).
 */
const pick = (bg, candidates, min = AA_TEXT) =>
  candidates.find((c) => contrastRatio(c, bg) >= min) ??
  (contrastRatio(BLACK, bg) >= contrastRatio(WHITE, bg) ? BLACK : WHITE);

/** Dark or light text, whichever reads better on `bg`. */
export const readableTextOn = (bg) =>
  contrastRatio(SLATE_900, bg) >= contrastRatio(WHITE, bg)
    ? pick(bg, [SLATE_900])
    : pick(bg, [WHITE]);

const cache = new Map();

/**
 * Colours for text, badges, borders and links on a note surface.
 * `isDark` means the background is dark and text is light.
 */
export const getNoteTheme = (color) => {
  const key = color || "#ffffff";
  if (cache.has(key)) return cache.get(key);

  const bg = parseColor(key) ?? WHITE;
  const fg = readableTextOn(bg);
  const isDark = relativeLuminance(fg) > relativeLuminance(bg);

  // Softer shades are tried first and kept only if they still pass AA
  const body = isDark
    ? pick(bg, [mix(WHITE, bg, 0.92)])
    : pick(bg, [SLATE_700, SLATE_900]);
  const muted = isDark
    ? pick(bg, [mix(WHITE, bg, 0.8), mix(WHITE, bg, 0.9)])
    : pick(bg, [SLATE_500, SLATE_600, SLATE_700, SLATE_900]);

  const badgeBg = isDark ? mix(BLACK, bg, 0.25) : mix(WHITE, bg, 0.7);
  const badgeFg = readableTextOn(badgeBg);

  const border = isDark ? mix(WHITE, bg, 0.25) : mix(SLATE_900, bg, 0.12);

  const link = isDark ? fg : pick(bg, [INDIGO_700]);

  // Pin icon: keep the familiar amber when it is visible, else use text colour
  const accent = contrastRatio(AMBER_500, bg) >= AA_NON_TEXT ? AMBER_500 : fg;

  const theme = {
    isDark,
    background: toHex(bg),
    fg: toHex(fg),
    body: toHex(body),
    muted: toHex(muted),
    badgeBg: toHex(badgeBg),
    badgeFg: toHex(badgeFg),
    border: toHex(border),
    link: toHex(link),
    accent: toHex(accent),
  };

  if (cache.size > 500) cache.clear();
  cache.set(key, theme);
  return theme;
};

/**
 * Inline style for a note-coloured surface. Children use the variables:
 *   text-(--note-fg) text-(--note-body) text-(--note-muted)
 *   bg-(--note-badge-bg) text-(--note-badge-fg) border-(--note-border)
 */
export const noteSurfaceStyle = (color) => {
  const t = getNoteTheme(color);

  return {
    backgroundColor: color || "#FFFFFF",
    color: t.fg,
    "--note-fg": t.fg,
    "--note-body": t.body,
    "--note-muted": t.muted,
    "--note-badge-bg": t.badgeBg,
    "--note-badge-fg": t.badgeFg,
    "--note-border": t.border,
    "--note-link": t.link,
    "--note-accent": t.accent,
  };
};

/* ------------------------- Rich text on a surface ------------------------- */

/**
 * The user's colour, darkened or lightened just enough to reach `min`
 * contrast on `bg`, so a red stays a (deeper) red instead of becoming grey.
 * Falls back to the plain readable text colour.
 */
export const ensureContrast = (color, bg, min = AA_TEXT) => {
  if (contrastRatio(color, bg) >= min) return color;

  const target = readableTextOn(bg);
  for (let step = 1; step <= 20; step += 1) {
    const candidate = mix(target, color, step / 20);
    if (contrastRatio(candidate, bg) >= min) return candidate;
  }
  return target;
};

/**
 * WCAG large text (18pt, or 14pt bold) may use 3:1. Content is adjusted
 * before layout, so size comes from structure: only h1 qualifies (bold,
 * 1.5em: 24px on a 16px base, 21px on a 14px base). h2/h3 are semibold and
 * smaller, so they use the normal 4.5:1.
 */
const isLargeText = (el) => !!el.closest("h1");

/**
 * Keep rich-text formatting readable on a note background, for display only
 * (stored content is never changed):
 *  - highlighted text gets dark or light text to suit the highlight colour
 *  - a user text colour below 4.5:1 on its background (3:1 for large text)
 *    is adjusted towards dark or light until it passes
 */
export const adaptRichTextColors = (root, surfaceColor) => {
  const surface = parseColor(surfaceColor) ?? WHITE;
  const highlightOf = (mark) =>
    parseColor(mark.style.backgroundColor) ?? DEFAULT_HIGHLIGHT;

  root.querySelectorAll("mark").forEach((mark) => {
    mark.style.color = toHex(readableTextOn(highlightOf(mark)));
  });

  root.querySelectorAll("span[style]").forEach((span) => {
    const color = parseColor(span.style.color);
    if (!color) return;

    const mark = span.closest("mark");
    const bg = mark ? highlightOf(mark) : surface;
    const min = isLargeText(span) ? AA_NON_TEXT : AA_TEXT;
    const fixed = ensureContrast(color, bg, min);

    if (fixed !== color) span.style.color = toHex(fixed);
  });
};
