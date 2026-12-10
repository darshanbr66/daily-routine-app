const mongoose = require("mongoose");

const SplitGroup = require("../../models/split/SplitGroup");
const SplitExpense = require("../../models/split/SplitExpense");
const SplitSettlement = require("../../models/split/SplitSettlement");
const { validationError } = require("../../utils/split/SplitError");
const access = require("./access.service");
const balances = require("./balance.service");
const outbox = require("./outbox.service");
const v = require("./validation");

/**
 * Phase 7: overall balances per person (ADR-026), the dashboard card and
 * module home, and spending analytics (financial rules §13).
 *
 * ADR-026: the overall balance with a person = Σ of the VERIFIED pairwise
 * balances between you and them over every group you share, direct groups
 * included. A group that is locked or whose balances can't be verified is
 * left out entirely and counted in `groupsBeingChecked`; nothing from it is
 * shown or added. All sums use BigInt and must stay safe integers.
 *
 * Analytics (§13): "my share" = Σ my share of active group expenses + Σ my
 * active personal expenses; by expenseDate; settlements and waivers are not
 * spending. Groups whose figures are hidden are excluded from analytics
 * and counted too, so a locked group never leaks amounts through totals.
 */
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const toSafe = (big) => {
  const n = Number(big);
  if (!Number.isSafeInteger(n)) throw new Error("Total exceeds the safe integer range.");
  return n;
};

/** Groups where the user is an active member (non-deleted). */
const activeMemberships = async (userId) => {
  const groups = await SplitGroup.find({ status: { $ne: "deleted" }, members: { $elemMatch: { user: oid(userId), status: "active", anonymized: false } } }).lean();
  return groups.map((group) => ({ group, me: access.resolveAccess(group, userId).member }));
};

/* ------------------------------------------------------------------ */
/* Overall balances (GET /balances)                                    */
/* ------------------------------------------------------------------ */

const personKey = (group, member) => (member.user && !member.anonymized ? `u:${member.user}` : `m:${group._id}:${member._id}`);

const overallBalances = async (userId) => {
  const memberships = await activeMemberships(userId);
  const people = new Map();
  let groupsBeingChecked = 0;
  for (const { group, me } of memberships) {
    const result = await balances.verifiedBalances(group, { pairwise: true });
    if (result.status !== balances.VERIFIED) {
      groupsBeingChecked += 1;
      continue;
    }
    const meId = String(me._id);
    for (const p of result.pairs) {
      let otherId;
      let delta;
      if (p.from === meId) {
        otherId = p.to;
        delta = -BigInt(p.amountMinor); // I owe them
      } else if (p.to === meId) {
        otherId = p.from;
        delta = BigInt(p.amountMinor); // they owe me
      } else continue;
      const other = group.members.find((m) => String(m._id) === otherId);
      if (!other) continue;
      const key = personKey(group, other);
      if (!people.has(key)) {
        people.set(key, {
          key,
          userId: key.startsWith("u:") ? String(other.user) : null,
          name: other.anonymized ? "Former member" : other.displayName,
          placeholder: !other.user,
          net: 0n,
          groups: [],
        });
      }
      const person = people.get(key);
      person.net += delta;
      person.groups.push({ groupId: String(group._id), groupName: group.name, type: group.type, netMinor: toSafe(delta) });
    }
  }
  let owe = 0n;
  let owed = 0n;
  const list = [...people.values()]
    .filter((p) => p.net !== 0n)
    .map((p) => {
      if (p.net < 0n) owe -= p.net;
      else owed += p.net;
      return { key: p.key, userId: p.userId, name: p.name, placeholder: p.placeholder, netMinor: toSafe(p.net), groups: p.groups.filter((g) => g.netMinor !== 0) };
    })
    .sort((a, b) => (Math.abs(b.netMinor) - Math.abs(a.netMinor)) || a.name.localeCompare(b.name));
  return {
    currency: "INR",
    source: "ledger",
    people: list,
    youOweMinor: toSafe(owe),
    youAreOwedMinor: toSafe(owed),
    netMinor: toSafe(owed - owe),
    groupsBeingChecked,
    groupCount: memberships.length,
  };
};

/** GET /balances/people/:key — one person, with the per-group rows (ADR-026). */
const personBalance = async (userId, key) => {
  if (typeof key !== "string" || !/^(u:[a-f0-9]{24}|m:[a-f0-9]{24}:[a-f0-9]{24})$/.test(key)) throw validationError("key", "Invalid person.");
  const all = await overallBalances(userId);
  const person = all.people.find((p) => p.key === key) || null;
  return { currency: all.currency, person, groupsBeingChecked: all.groupsBeingChecked };
};

/* ------------------------------------------------------------------ */
/* Spending (GET /reports/spending)                                    */
/* ------------------------------------------------------------------ */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const GROUP_BY = ["category", "month", "group"];
const SCOPES = ["all", "personal", "group"];

const readRange = (query) => {
  const today = new Date().toISOString().slice(0, 10);
  const from = query.from === undefined ? `${today.slice(0, 7)}-01` : query.from;
  const to = query.to === undefined ? today : query.to;
  if (!DATE.test(from) || !DATE.test(to) || from > to) throw validationError("from", "Use from ≤ to as YYYY-MM-DD.");
  return { from, to };
};

/** All the rows that make up "my share" in a range, for totals AND the list (FR-7.3). */
const spendingRows = async (userId, { from, to, scope = "all", groupId = null }) => {
  const rows = [];
  let groupsBeingChecked = 0;
  if (scope !== "personal") {
    const memberships = (await SplitGroup.find({ status: { $ne: "deleted" }, "members.user": oid(userId) }).lean())
      .map((group) => ({ group, resolved: access.resolveAccess(group, userId) }))
      .filter((x) => x.resolved && (!groupId || String(x.group._id) === String(groupId)));
    for (const { group, resolved } of memberships) {
      const result = await balances.verifiedBalances(group);
      if (result.status !== balances.VERIFIED) {
        groupsBeingChecked += 1;
        continue;
      }
      const me = resolved.member._id;
      const expenses = await SplitExpense.find({ group: group._id, status: "active", expenseDate: { $gte: from, $lte: to }, "shares.member": me }, { description: 1, category: 1, expenseDate: 1, shares: 1 }).lean();
      for (const e of expenses) {
        const share = e.shares.find((s) => String(s.member) === String(me));
        if (share) rows.push({ id: String(e._id), scope: "group", groupId: String(group._id), groupName: group.name, description: e.description, category: e.category, expenseDate: e.expenseDate, amountMinor: share.shareMinor });
      }
    }
  }
  if (scope !== "group" && !groupId) {
    const personal = await SplitExpense.find({ scope: "personal", owner: oid(userId), status: "active", expenseDate: { $gte: from, $lte: to } }, { description: 1, category: 1, expenseDate: 1, amountMinor: 1 }).lean();
    for (const e of personal) rows.push({ id: String(e._id), scope: "personal", groupId: null, groupName: null, description: e.description, category: e.category, expenseDate: e.expenseDate, amountMinor: e.amountMinor });
  }
  rows.sort((a, b) => (a.expenseDate === b.expenseDate ? (a.id < b.id ? 1 : -1) : a.expenseDate < b.expenseDate ? 1 : -1));
  return { rows, groupsBeingChecked };
};

const spendingReport = async (req) => {
  const { from, to } = readRange(req.query);
  const groupBy = req.query.groupBy === undefined ? "category" : v.oneOf(req.query.groupBy, "groupBy", GROUP_BY);
  const scope = req.query.scope === undefined ? "all" : v.oneOf(req.query.scope, "scope", SCOPES);
  const groupId = req.query.groupId === undefined ? null : v.objectId(req.query.groupId, "Group");
  const { rows, groupsBeingChecked } = await spendingRows(req.user.id, { from, to, scope, groupId });
  const buckets = new Map();
  let total = 0n;
  for (const r of rows) {
    const key = groupBy === "category" ? r.category : groupBy === "month" ? r.expenseDate.slice(0, 7) : r.groupId || "personal";
    const label = groupBy === "group" ? r.groupName || "Personal" : key;
    if (!buckets.has(key)) buckets.set(key, { key, label, total: 0n, count: 0 });
    const b = buckets.get(key);
    b.total += BigInt(r.amountMinor);
    b.count += 1;
    total += BigInt(r.amountMinor);
  }
  const list = [...buckets.values()]
    .map((b) => ({ key: b.key, label: b.label, totalMinor: toSafe(b.total), count: b.count }))
    .sort((a, b) => (groupBy === "month" ? (a.key < b.key ? -1 : 1) : b.totalMinor - a.totalMinor || (a.key < b.key ? -1 : 1)));
  return {
    currency: "INR",
    from,
    to,
    groupBy,
    scope,
    totalMinor: toSafe(total),
    buckets: list,
    items: rows.slice(0, 200),
    itemCount: rows.length,
    groupsBeingChecked,
  };
};

/* ------------------------------------------------------------------ */
/* Dashboard card and module home                                      */
/* ------------------------------------------------------------------ */

const pendingConfirmations = async (userId) => {
  const memberships = await activeMemberships(userId);
  if (memberships.length === 0) return 0;
  return SplitSettlement.countDocuments({ status: "pending", $or: memberships.map(({ group, me }) => ({ group: group._id, confirmerMember: me._id })) });
};

/** GET /dashboard/summary (API §3.12). Hidden card → { visible: false } only. */
const dashboardSummary = async (userId) => {
  const prefs = await outbox.preferencesOf(userId);
  if (!prefs.dashboardCard.visible) return { visible: false };
  const today = new Date().toISOString().slice(0, 10);
  const [overall, month, pending] = await Promise.all([
    overallBalances(userId),
    spendingRows(userId, { from: `${today.slice(0, 7)}-01`, to: today }),
    pendingConfirmations(userId),
  ]);
  return {
    visible: true,
    masked: prefs.dashboardCard.maskAmounts,
    currency: "INR",
    youOweMinor: overall.youOweMinor,
    youAreOwedMinor: overall.youAreOwedMinor,
    netMinor: overall.netMinor,
    thisMonthMyShareMinor: toSafe(month.rows.reduce((sum, r) => sum + BigInt(r.amountMinor), 0n)),
    pendingConfirmations: pending,
    groupsBeingChecked: Math.max(overall.groupsBeingChecked, month.groupsBeingChecked),
    groupCount: overall.groupCount,
  };
};

/** GET /dashboard — module home: overall position, people, this month, pending. */
const dashboardHome = async (userId) => {
  const today = new Date().toISOString().slice(0, 10);
  const [overall, month, pending] = await Promise.all([
    overallBalances(userId),
    spendingRows(userId, { from: `${today.slice(0, 7)}-01`, to: today }),
    pendingConfirmations(userId),
  ]);
  return {
    ...overall,
    thisMonthMyShareMinor: toSafe(month.rows.reduce((sum, r) => sum + BigInt(r.amountMinor), 0n)),
    pendingConfirmations: pending,
  };
};

module.exports = { overallBalances, personBalance, spendingReport, spendingRows, dashboardSummary, dashboardHome };
