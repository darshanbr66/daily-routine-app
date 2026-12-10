/**
 * Financial visibility on the client (phase-4 plan §9.4; R7 strict, S6).
 *
 * The server is the authority: while a group is locked, or its balances
 * could not be verified, every response for it carries no figures. This
 * module makes sure the client never shows figures it loaded EARLIER:
 *
 *   - `hiddenGroupsIn` / `verifiedGroupsIn` read a response and say which
 *     groups it declares hidden (locked / unverified) or verified;
 *   - `createFinancialState` remembers, per group, that figures must be
 *     hidden. Only a whole-group "verified" response whose request
 *     STARTED after the group was hidden lifts it, so a slow response
 *     from before the lock can never bring figures back;
 *   - `purgeAction` decides what happens to each cached query of a hidden
 *     group (remove it, or scrub the group's card in a groups list);
 *   - `scrubFigures` removes every figure from a response that arrived
 *     for a hidden group from a request sent before it was hidden.
 *
 * Pure: no React, no network. The client does no money arithmetic here.
 */

export const VERIFIED = "verified";
const HIDDEN_STATUSES = new Set(["locked", "unverified"]);

const AMOUNT_KEY = /(Minor|^bps|^shareUnits)$/;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Does this single object (not its children) say its figures are hidden? */
const declaresHidden = (value) =>
  isObject(value) &&
  (HIDDEN_STATUSES.has(value.balanceStatus) ||
    value.financialsHidden === true ||
    (isObject(value.financialLock) && value.financialLock.locked === true));

/** Does this value, at any depth, declare hidden figures? */
export const declaresHiddenDeep = (value, depth = 0) => {
  if (depth > 6 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => declaresHiddenDeep(item, depth + 1));
  if (declaresHidden(value)) return true;
  return Object.values(value).some((child) => declaresHiddenDeep(child, depth + 1));
};

/** The group id in a Split & Settle URL ("/split/groups/<id>/…"), or null. */
export const groupIdFromUrl = (url) => {
  const match = /\/split\/groups\/([a-f0-9]{24})(?:[/?#]|$)/.exec(typeof url === "string" ? url : "");
  return match ? match[1] : null;
};

/**
 * Group ids a successful response declares hidden.
 * `groupId` is the group the request was about (from its URL or body);
 * a groups list (array of cards) names each card's own group.
 */
export const hiddenGroupsIn = (data, groupId = null) => {
  const ids = new Set();
  // an array is a groups list only when the request was about no single group;
  // an array for one group (e.g. an expense's revisions) is read as a whole
  if (Array.isArray(data) && !groupId) {
    for (const card of data) if (declaresHidden(card) && card.id) ids.add(String(card.id));
    return ids;
  }
  if (!declaresHiddenDeep(data)) return ids;
  const id = groupId || (isObject(data) && (data.groupId || (data.balanceStatus !== undefined && data.id))) || null;
  if (id) ids.add(String(id));
  return ids;
};

/**
 * Group ids a successful response states are verified as a WHOLE group:
 * a group view, a balances response or a groups-list card with
 * balanceStatus "verified" and no lock. Expense responses never lift a
 * hidden state on their own.
 */
export const verifiedGroupsIn = (data, groupId = null) => {
  const ids = new Set();
  const ok = (value) => isObject(value) && value.balanceStatus === VERIFIED && !(isObject(value.financialLock) && value.financialLock.locked === true);
  if (Array.isArray(data) && groupId) return ids; // lists about one group never lift it
  if (Array.isArray(data)) {
    for (const card of data) if (ok(card) && card.id) ids.add(String(card.id));
    return ids;
  }
  if (!ok(data) || declaresHiddenDeep(data)) return ids;
  const id = groupId || data.id || null;
  if (id) ids.add(String(id));
  return ids;
};

/** A refused request because the group is locked (423 GROUP_LOCKED). */
export const isLockedError = (error) => {
  const response = error && error.response;
  if (!response) return false;
  return response.status === 423 || Boolean(response.data && response.data.code === "GROUP_LOCKED");
};

/**
 * Does a cached value still hold any figure? Numbers under amount-like
 * keys, itemized breakdowns, receipt lists, or a receipt's bytes.
 */
export const hasFigures = (value, depth = 0) => {
  if (value === null || value === undefined || depth > 12) return false;
  if (typeof Blob !== "undefined" && value instanceof Blob) return true;
  if (typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => hasFigures(item, depth + 1));
  for (const [key, child] of Object.entries(value)) {
    if (AMOUNT_KEY.test(key) && typeof child === "number") return true;
    if (key === "details" && isObject(child) && !("reason" in child)) return true;
    if (key === "receipts" && Array.isArray(child) && child.length > 0) return true;
    if (hasFigures(child, depth + 1)) return true;
  }
  return false;
};

/**
 * A copy without any figure (mirror of the server's last-line net):
 * amount-like numbers → null, itemized breakdowns → null, receipt lists
 * → [], and every object that had a figure is marked hidden.
 */
export const scrubFigures = (value, parentKey = "") => {
  if (Array.isArray(value)) {
    if (parentKey === "receipts") return [];
    return value.map((item) => scrubFigures(item, parentKey));
  }
  if (!isObject(value)) return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "details" && isObject(child) && !("reason" in child)) out[key] = null;
    else if (AMOUNT_KEY.test(key) && typeof child === "number") out[key] = null;
    else out[key] = scrubFigures(child, key);
  }
  if ("balanceStatus" in out && out.balanceStatus === VERIFIED) out.balanceStatus = "locked";
  if ("financialsHidden" in out) out.financialsHidden = true;
  return out;
};

/**
 * What to do with one cached query when `groupId` becomes hidden.
 * Query keys (hooks/useSplit*.js):
 *   ["split", "group" | "expenses" | "expense" | "revisions" | "receipt" | "balances" | "member-balance", groupId, …]
 *   ["split", "groups", …]          — groups list (cards of many groups)
 *   ["split", "preview", "<json>"]  — split preview (body names the group)
 * @returns "remove" | "scrub-card" | "keep"
 */
const GROUP_SCOPED = new Set(["group", "expenses", "expense", "revisions", "receipt", "balances", "member-balance", "settlements", "settlement", "transitions", "activity"]);

export const purgeAction = (queryKey, groupId) => {
  if (!Array.isArray(queryKey) || queryKey[0] !== "split") return "keep";
  const kind = queryKey[1];
  if (GROUP_SCOPED.has(kind)) return String(queryKey[2]) === String(groupId) ? "remove" : "keep";
  if (kind === "groups") return "scrub-card";
  if (kind === "preview") {
    try {
      const body = typeof queryKey[2] === "string" ? JSON.parse(queryKey[2]) : null;
      return body && String(body.groupId) === String(groupId) ? "remove" : "keep";
    } catch {
      return "remove";
    }
  }
  return "keep";
};

/** A groups list with the card of `groupId` scrubbed (others unchanged). */
export const scrubGroupCard = (cards, groupId) =>
  Array.isArray(cards)
    ? cards.map((card) =>
        card && String(card.id) === String(groupId) ? { ...scrubFigures(card), balanceStatus: card.balanceStatus === VERIFIED ? "locked" : card.balanceStatus } : card
      )
    : cards;

/**
 * Per-group hidden state with request tickets (monotonic counter).
 *   ticket()                — taken when a request starts
 *   hide(groupId)           — a response or error declared the group hidden
 *   verify(groupId, ticket) — a whole-group verified response; lifts the
 *                             hidden state only if its request started
 *                             after the group was hidden
 *   isHidden(groupId)
 *   hiddenSince(groupId)    — ticket at which it was hidden (or null)
 *   subscribe(listener)     — listener({ type: "hidden" | "verified", groupId })
 */
export const createFinancialState = () => {
  let counter = 0;
  const hidden = new Map(); // groupId → ticket when hidden
  const listeners = new Set();
  const emit = (event) => listeners.forEach((listener) => listener(event));
  return {
    ticket: () => ++counter,
    hide(groupId) {
      if (!groupId) return;
      const id = String(groupId);
      const first = !hidden.has(id);
      hidden.set(id, ++counter);
      // emitted every time: a later lock signal purges again what arrived meanwhile
      emit({ type: "hidden", groupId: id, first });
    },
    verify(groupId, ticket) {
      const id = String(groupId);
      if (!hidden.has(id)) return false;
      if (!(Number.isSafeInteger(ticket) && ticket > hidden.get(id))) return false;
      hidden.delete(id);
      emit({ type: "verified", groupId: id });
      return true;
    },
    isHidden: (groupId) => Boolean(groupId) && hidden.has(String(groupId)),
    hiddenSince: (groupId) => (groupId && hidden.has(String(groupId)) ? hidden.get(String(groupId)) : null),
    hiddenGroups: () => [...hidden.keys()],
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};

/**
 * Applies one finished request to the state and returns the data callers
 * may keep: scrubbed when the group was hidden after the request started
 * (a response from before the lock must not bring figures back).
 */
export const observeResponse = (state, { data, groupId = null, ticket }) => {
  for (const id of hiddenGroupsIn(data, groupId)) state.hide(id);
  for (const id of verifiedGroupsIn(data, groupId)) state.verify(id, ticket);
  if (Array.isArray(data) && !groupId) {
    // groups list: scrub only the cards of groups still hidden
    return data.map((card) => (card && state.isHidden(card.id) && hasFigures(card) ? scrubGroupCard([card], card.id)[0] : card));
  }
  const id = groupId || (isObject(data) && (data.groupId || data.id)) || null;
  if (id && state.isHidden(id) && hasFigures(data)) return scrubFigures(data);
  return data;
};

/** Applies a failed request: 423 GROUP_LOCKED hides the group. */
export const observeError = (state, { error, groupId = null }) => {
  if (groupId && isLockedError(error)) state.hide(groupId);
};

/**
 * May a figure be shown? Only when the group is not hidden on the client
 * AND the object holding it says its own figures are verified/visible.
 */
export const showFigures = ({ hidden, group, item } = {}) => {
  if (hidden) return false;
  if (group && (group.balanceStatus !== VERIFIED || (group.financialLock && group.financialLock.locked))) return false;
  if (item && item.financialsHidden !== false) return false;
  return true;
};

/** A figure for display, or null when it must not be shown. */
export const figure = (value, visible) => (visible && Number.isSafeInteger(value) ? value : null);

export const HIDDEN_AMOUNT_TEXT = "Amount hidden while balances are checked";
export const HIDDEN_RECEIPTS_TEXT = "Receipts are hidden while balances are checked";
export const VERIFYING_TEXT = "Balances are being verified";

/**
 * Banner text for a locked or unverified group (P5, R6), or null.
 * `formatDate` turns the "YYYY-MM-DD" date into display text.
 */
export const lockBannerText = (group, formatDate = (date) => date) => {
  if (!group) return null;
  const lock = isObject(group.financialLock) && group.financialLock.locked === true ? group.financialLock : null;
  const unverified = HIDDEN_STATUSES.has(group.balanceStatus);
  if (!lock && !unverified) return null;
  const parts = [];
  if (lock && lock.since) parts.push(`Under review since ${formatDate(lock.since)}`);
  if (lock && typeof lock.reference === "string" && /^R-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(lock.reference)) parts.push(`Reference ${lock.reference}`);
  return {
    title: "Balances are being checked",
    body:
      "Adding, editing or deleting expenses, leaving and removing members are paused. You can still view everything, rename the group, manage invites and transfer ownership.",
    footer: parts.length > 0 ? parts.join(" · ") : null,
  };
};
