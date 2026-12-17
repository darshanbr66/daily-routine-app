import dayjs from "dayjs";

import { formatFileSize } from "@/features/notes/hooks/useNoteAttachments";

const ACCESS = {
  public: "Anyone with the link",
  restricted: "Only people added",
};

const PERMISSION = { view: "Viewer", edit: "Editor" };

const capitalize = (v) =>
  typeof v === "string" && v ? v[0].toUpperCase() + v.slice(1) : v;

const dateText = (value) =>
  value ? dayjs(value).format("D MMM YYYY, h:mm A") : "Never";

/**
 * Sentence for an activity record (actor name is shown separately) and
 * the before/after details to show under it.
 *
 * Returns { text, change?: { kind, from, to }, detail?, revisions? }
 */
export const describeActivity = (a) => {
  switch (a.action) {
    case "note_created":
      return { text: "created this note" };

    case "title_changed":
      return {
        text: "renamed the note",
        change: { kind: "text", from: a.from, to: a.to },
      };

    case "content_changed": {
      const delta = (a.meta?.charsAfter ?? 0) - (a.meta?.charsBefore ?? 0);
      return {
        text: "updated the note content",
        detail:
          a.meta && delta !== 0
            ? `${delta > 0 ? "+" : "−"}${Math.abs(delta)} characters`
            : null,
        revisions: { from: a.fromRevision, to: a.toRevision },
      };
    }

    case "version_restored":
      return {
        text: `restored version ${a.meta?.restoredRevision ?? ""}`.trim(),
        revisions: { from: a.fromRevision, to: a.toRevision },
      };

    case "category_changed":
      return {
        text: "changed the category",
        change: {
          kind: "chip",
          from: capitalize(a.from),
          to: capitalize(a.to),
        },
      };

    case "color_changed":
      return {
        text: "changed the note colour",
        change: { kind: "color", from: a.from, to: a.to },
      };

    case "pin_changed":
      return { text: a.to ? "pinned the note" : "unpinned the note" };

    case "attachment_uploaded":
      return {
        text: `uploaded ${a.to}`,
        detail: a.meta?.size ? formatFileSize(a.meta.size) : null,
        file: true,
      };

    case "attachment_deleted":
      return { text: `deleted ${a.from}`, file: true };

    case "attachment_replaced":
      return {
        text: `replaced ${a.from}`,
        change: { kind: "text", from: a.from, to: a.to },
        file: true,
      };

    case "share_created":
      return {
        text: "started sharing this note",
        detail: a.to
          ? `${ACCESS[a.to.access] || a.to.access} · ${
              PERMISSION[a.to.permission] || a.to.permission
            }`
          : null,
      };

    case "share_access_changed":
      return {
        text: "changed who can open the link",
        change: {
          kind: "chip",
          from: ACCESS[a.from] || a.from,
          to: ACCESS[a.to] || a.to,
        },
      };

    case "share_permission_changed":
      return {
        text: "changed sharing permission",
        change: {
          kind: "chip",
          from: PERMISSION[a.from] || a.from,
          to: PERMISSION[a.to] || a.to,
        },
      };

    case "share_attachments_changed":
      return {
        text: a.to
          ? "started sharing attachments"
          : "stopped sharing attachments",
      };

    case "share_expiry_changed":
      return {
        text: "changed the link expiry",
        change: { kind: "chip", from: dateText(a.from), to: dateText(a.to) },
      };

    case "recipient_added":
      return { text: `added ${a.to}` };

    case "recipient_removed":
      return { text: `removed ${a.from}` };

    case "share_revoked":
      return { text: "stopped sharing (link revoked)" };

    case "link_created":
      return {
        text: "created a public link",
        detail: a.to
          ? `Anyone with the link · ${
              PERMISSION[a.to.permission] || a.to.permission
            }`
          : null,
      };

    case "link_permission_changed":
      return {
        text: "changed the public link's permission",
        change: {
          kind: "chip",
          from: PERMISSION[a.from] || a.from,
          to: PERMISSION[a.to] || a.to,
        },
      };

    case "link_attachments_changed":
      return {
        text: a.to
          ? "shared attachments on the public link"
          : "stopped sharing attachments on the public link",
      };

    case "link_expiry_changed":
      return {
        text: "changed the public link's expiry",
        change: { kind: "chip", from: dateText(a.from), to: dateText(a.to) },
      };

    case "link_revoked":
      return {
        text: a.meta?.replaced
          ? "replaced the public link (old link turned off)"
          : "turned off the public link",
      };

    default:
      return { text: "made a change" };
  }
};

/** "Today", "Yesterday", "Monday", or "3 Dec 2026" */
export const dayLabel = (value) => {
  const d = dayjs(value);
  const today = dayjs().startOf("day");

  if (d.isAfter(today)) return "Today";
  if (d.isAfter(today.subtract(1, "day"))) return "Yesterday";
  if (d.isAfter(today.subtract(6, "day"))) return d.format("dddd");
  return d.format("D MMM YYYY");
};

export const timeLabel = (value) => dayjs(value).format("h:mm A");

export const dateTimeLabel = (value) =>
  value ? dayjs(value).format("D MMM YYYY, h:mm A") : "";

/** Group a newest-first list into [{ label, items }] by day. */
export const groupByDay = (items = []) => {
  const groups = [];

  for (const item of items) {
    const label = dayLabel(item.createdAt);
    const last = groups[groups.length - 1];

    if (last?.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }

  return groups;
};
