/**
 * Client-side checks matching the server's (validation.js). They give
 * fast feedback only; the server validates everything again.
 */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const NAME_MAX = 60;

export const GROUP_TYPES = Object.freeze([
  { value: "home", label: "Home", icon: "🏠" },
  { value: "trip", label: "Trip", icon: "✈️" },
  { value: "couple", label: "Couple", icon: "💑" },
  { value: "work", label: "Work", icon: "💼" },
  { value: "other", label: "Other", icon: "👥" },
]);

export const GROUP_COLORS = Object.freeze(["indigo", "teal", "emerald", "amber", "rose", "sky", "violet", "slate"]);

/** Enabled currencies (server registry: only INR today). */
export const CURRENCIES = Object.freeze([{ code: "INR", label: "Indian rupee (₹)" }]);

export const cleanText = (value) => (typeof value === "string" ? value.replace(CONTROL_CHARS, "").trim() : "");

/** Returns an error message, or null when the name is fine. */
export const validateName = (value, what = "Name") => {
  const text = cleanText(value);
  if (text.length === 0) return `${what} is required.`;
  if (text.length > NAME_MAX) return `${what} must be at most ${NAME_MAX} characters.`;
  return null;
};

export const validateEmail = (value) => {
  const text = cleanText(value).toLowerCase();
  if (text.length === 0) return null; // optional
  if (text.length > 254 || !EMAIL_PATTERN.test(text)) return "Enter a valid email address, or leave it empty.";
  return null;
};

/** Group form → request body (only the fields the server accepts). */
export const groupBody = ({ name, type, icon, color, currency, membersCanAddMembers }) => {
  const body = { name: cleanText(name) };
  if (type) body.type = type;
  if (typeof icon === "string") body.icon = cleanText(icon);
  if (color) body.color = color;
  if (currency) body.currency = currency;
  if (typeof membersCanAddMembers === "boolean") body.settings = { membersCanAddMembers };
  return body;
};

/** Placeholder form → request body. */
export const placeholderBody = ({ displayName, email }) => {
  const body = { displayName: cleanText(displayName) };
  const cleanedEmail = cleanText(email).toLowerCase();
  if (cleanedEmail) body.email = cleanedEmail;
  return body;
};
