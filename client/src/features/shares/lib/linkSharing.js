/**
 * Public note links ("Anyone with the link"): rules and wording shared
 * by the share dialog, kept free of React and app imports so they can
 * be unit-tested with node --test.
 */

export const LINK_EDITOR_WARNING =
  "Anyone with this link can edit this note. Only share it with people you trust.";

export const PERMISSIONS = {
  view: {
    title: "Viewer",
    description: "Can view the note and its shared attachments.",
  },
  edit: {
    title: "Editor",
    description: "Can edit the note and manage its shared attachments.",
  },
};

export const LINK_EXPIRY_OPTIONS = [
  { value: "never", label: "Never expires" },
  { value: "1", label: "Expires in 1 day" },
  { value: "7", label: "Expires in 7 days" },
  { value: "30", label: "Expires in 30 days" },
];

/**
 * expiresAt to send for an expiry choice:
 *  "keep"  -> undefined (leave the link's expiry as it is)
 *  "never" -> null (no expiry)
 *  "<n>"   -> n days from now, ISO string
 */
export const expiresAtFor = (choice, now = new Date()) => {
  if (choice === "keep") return undefined;
  if (choice === "never" || !choice) return null;

  const days = Number(choice);
  if (!Number.isInteger(days) || days <= 0) return null;

  const date = new Date(now.getTime());
  date.setDate(date.getDate() + days);
  return date.toISOString();
};

/** The link that matters to the owner: active or expired, not revoked. */
export const currentLink = (links) =>
  (Array.isArray(links) ? links : []).find(
    (link) => link && link.status !== "revoked"
  ) ?? null;

/**
 * Status of a link at `now`. The server's status is the authority; the
 * time check covers a dialog left open past the expiry.
 */
export const linkStatus = (link, now = Date.now()) => {
  if (!link) return "none";
  if (link.status === "revoked") return "revoked";
  if (link.status === "expired") return "expired";
  if (link.expiresAt && new Date(link.expiresAt).getTime() <= now) {
    return "expired";
  }
  return "active";
};

export const STATUS_LABELS = {
  active: { label: "Active", tone: "success" },
  expired: { label: "Expired", tone: "warning" },
  revoked: { label: "Turned off", tone: "muted" },
  none: { label: "No link", tone: "muted" },
};

/** Which panel the dialog opens on. */
export const initialAccessMode = ({ links, share } = {}) => {
  if (currentLink(links)) return "link";
  if (share?.access === "restricted") return "restricted";
  return "link";
};

/**
 * What a "Save changes" on the current link would send, or null when
 * nothing changed (so the button can be disabled).
 */
export const linkChanges = (link, { permission, includeAttachments, expiry }) => {
  if (!link) return null;

  const changes = {};

  if (permission && permission !== link.permission) {
    changes.permission = permission;
  }
  if (
    typeof includeAttachments === "boolean" &&
    includeAttachments !== link.includeAttachments
  ) {
    changes.includeAttachments = includeAttachments;
  }

  const expiresAt = expiresAtFor(expiry);
  if (expiresAt !== undefined && !(expiresAt === null && !link.expiresAt)) {
    changes.expiresAt = expiresAt;
  }

  return Object.keys(changes).length ? changes : null;
};

/** Shown in place of the URL once it can no longer be retrieved. */
export const maskedLink = (origin, hint) =>
  `${String(origin || "").replace(/\/+$/, "")}/s/••••••••${hint || ""}`;
