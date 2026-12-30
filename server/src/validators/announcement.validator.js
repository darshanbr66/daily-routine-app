const { STATUSES } = require("../models/Announcement");
const { STATUSES: DELIVERY_STATUSES } = require("../models/AnnouncementDelivery");
const { cleanContent } = require("../services/announcements/blocks");
const { badRequest, body, choice, objectId, paging, search } = require("./admin.validator");

const MAX_SELECTED = 500;
const MAX_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;

const parseAudience = (audience) => {
  if (audience?.type === "all") return { type: "all", users: [] };
  if (audience?.type !== "selected" || !Array.isArray(audience.users)) {
    throw badRequest("Choose who receives the announcement.");
  }
  const users = [...new Set(audience.users.map((id) => objectId(id, "recipient")))];
  if (users.length > MAX_SELECTED) {
    throw badRequest(`Select up to ${MAX_SELECTED} people, or everyone who is eligible.`);
  }
  return { type: "selected", users };
};

/** A draft: it may be incomplete, but nothing in it may be invalid. */
const parseDraft = (raw) => {
  const draft = body(raw);
  return {
    ...cleanContent(draft),
    audience: draft.audience === undefined ? { type: "all", users: [] } : parseAudience(draft.audience),
  };
};

/** @returns the time to start, or null for now */
const parseSchedule = (raw, now) => {
  const { scheduledAt } = body(raw ?? {});
  if (scheduledAt === undefined || scheduledAt === null) return null;
  const time =
    typeof scheduledAt === "string" && /^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(scheduledAt)
      ? new Date(scheduledAt)
      : new Date(NaN);
  if (Number.isNaN(time.getTime())) throw badRequest("Choose a valid date and time.");
  if (time <= now) throw badRequest("Choose a time in the future.");
  if (time - now > MAX_AHEAD_MS) throw badRequest("Choose a time within one year.");
  return time;
};

const parseAnnouncementList = (query) => ({
  ...paging(query, 25),
  search: search(query),
  status: choice(query, "status", STATUSES),
});

const parseDeliveryList = (query) => ({
  ...paging(query, 25),
  status: choice(query, "status", DELIVERY_STATUSES),
});

module.exports = { parseDraft, parseSchedule, parseAnnouncementList, parseDeliveryList };
