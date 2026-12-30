const mongoose = require("mongoose");

const { ACTIONS } = require("../models/AdminAuditLog");

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

const MAX_PAGE = 10_000;
const MAX_LIMIT = 100;
const MAX_SEARCH = 100;
const MIN_REASON = 3;
const MAX_REASON = 300;

const ROLES = ["user", "admin"];
const STATUSES = ["active", "inactive", "blocked"];

const objectId = (value, name = "id") => {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    throw badRequest(`The ${name} is not valid.`);
  }
  return value.toLowerCase();
};

/** A query value: "" when missing. Repeated values (?a=1&a=2) are refused. */
const text = (query, name) => {
  const value = query[name];
  if (value === undefined) return "";
  if (typeof value !== "string") throw badRequest(`"${name}" is not valid.`);
  return value.trim();
};

/** One of `allowed`, or null when missing or "all". */
const choice = (query, name, allowed) => {
  const value = text(query, name);
  if (value === "" || value === "all") return null;
  if (!allowed.includes(value)) throw badRequest(`"${name}" is not valid.`);
  return value;
};

const wholeNumber = (query, name, fallback, max) => {
  const value = text(query, name);
  if (value === "") return fallback;
  if (!/^[1-9]\d{0,5}$/.test(value) || Number(value) > max) {
    throw badRequest(`"${name}" must be a whole number from 1 to ${max}.`);
  }
  return Number(value);
};

const paging = (query, defaultLimit) => ({
  page: wholeNumber(query, "page", 1, MAX_PAGE),
  limit: wholeNumber(query, "limit", defaultLimit, MAX_LIMIT),
});

const search = (query) => {
  const value = text(query, "search");
  if (value.length > MAX_SEARCH) throw badRequest("The search is too long.");
  return value;
};

const date = (query, name) => {
  const value = text(query, name);
  if (value === "") return null;
  const parsed = /^\d{4}-\d{2}-\d{2}/.test(value) ? new Date(value) : new Date(NaN);
  if (Number.isNaN(parsed.getTime())) throw badRequest(`"${name}" is not a valid date.`);
  return parsed;
};

const boolean = (query, name) => {
  const value = choice(query, name, ["true", "false"]);
  return value === null ? null : value === "true";
};

const parseUserList = (query) => ({
  ...paging(query, 25),
  search: search(query),
  role: choice(query, "role", ROLES),
  status: choice(query, "status", STATUSES),
  sort: choice(query, "sort", ["newest", "oldest", "name", "email"]) ?? "newest",
});

const CONTENT_LIMIT = 20;

const CONTENT_QUERIES = {
  tasks: (query) => ({
    search: search(query),
    status: choice(query, "status", ["todo", "in-progress", "completed"]),
    priority: choice(query, "priority", ["low", "medium", "high"]),
    sort: choice(query, "sort", ["newest", "oldest", "dueDate", "priority", "title"]) ?? "newest",
  }),
  habits: () => ({}),
  goals: () => ({}),
  events: (query) => ({
    when: choice(query, "when", ["upcoming", "past"]),
    search: search(query),
    type: text(query, "type") || null,
    from: date(query, "startDate"),
    to: date(query, "endDate"),
    sort: choice(query, "sort", ["date", "title", "priority", "newest", "oldest"]) ?? "date",
  }),
  notes: (query) => ({
    search: search(query),
    category: text(query, "category") || null,
    isPinned: boolean(query, "isPinned"),
  }),
  routines: (query) => ({
    search: search(query),
    timeOfDay: text(query, "timeOfDay") || null,
    isActive: boolean(query, "isActive"),
  }),
};

const parseContentList = (kind, query) => ({
  ...paging(query, CONTENT_LIMIT),
  ...CONTENT_QUERIES[kind](query),
});

const parseShareList = (query) => ({
  ...paging(query, CONTENT_LIMIT),
  search: search(query),
  direction: choice(query, "direction", ["sent", "received"]) ?? "sent",
  state: choice(query, "state", ["active", "expired", "stopped"]),
});

const parseSavingsHistory = (query) => ({
  ...paging(query, CONTENT_LIMIT),
  type: choice(query, "type", ["challenge", "extra"]) ?? "challenge",
  year: wholeNumber(query, "year", null, 2100),
});

const parseAuditList = (query) => {
  const actor = text(query, "actor");
  const user = text(query, "user");
  return {
    ...paging(query, 25),
    action: choice(query, "action", ACTIONS),
    actor: actor ? objectId(actor, "administrator") : null,
    user: user ? objectId(user, "user") : null,
    from: date(query, "from"),
    to: date(query, "to"),
  };
};

const body = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw badRequest("The request is not valid.");
  }
  return value;
};

const parseStatusChange = (raw) => {
  const { status, reason } = body(raw);
  if (!STATUSES.includes(status)) throw badRequest("Choose a valid status.");
  if (status === "active") return { status, reason: "" };

  const cleaned = typeof reason === "string" ? reason.trim() : "";
  if (cleaned.length < MIN_REASON || cleaned.length > MAX_REASON) {
    throw badRequest(`Give a reason of ${MIN_REASON} to ${MAX_REASON} characters.`);
  }
  return { status, reason: cleaned };
};

const parseRoleChange = (raw) => {
  const { role } = body(raw);
  if (!ROLES.includes(role)) throw badRequest("Choose a valid role.");
  return { role };
};

module.exports = {
  badRequest,
  body,
  choice,
  objectId,
  paging,
  search,
  text,
  parseUserList,
  parseContentList,
  parseShareList,
  parseSavingsHistory,
  parseAuditList,
  parseStatusChange,
  parseRoleChange,
};
