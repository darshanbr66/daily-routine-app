const mongoose = require("mongoose");

const SplitGroup = require("../../models/split/SplitGroup");
const SplitLedgerEntry = require("../../models/split/SplitLedgerEntry");
const SplitExpense = require("../../models/split/SplitExpense");
const { SplitError, validationError } = require("../../utils/split/SplitError");
const engine = require("./engine");
const access = require("./access.service");
const lockService = require("./lock.service");

/**
 * Verified balances (ADR-005, phase-4 plan §6.1, P4, R7).
 *
 * Every balance-type figure in every response is built here, from the
 * ledger, bounded by ONE sequence S read from the group document, and
 * cross-checked against the cache. The cache is never displayed.
 *
 *   locked group           → status "locked": no figures at all (R7)
 *   any check fails        → status "unverified": no figures, the group is
 *                            locked (cache_drift only when the cache alone
 *                            disagrees; structural failures are
 *                            reconciliation_failed — P6)
 *   otherwise              → status "verified": ledger figures, asOfSequence S
 *
 * Checks for a whole-group read (group view, balances, member detail,
 * expense write responses):
 *   1. entries with sequence ≤ S are exactly S, the lowest is 1;
 *   2. nothing committed beyond the group's ledgerSeq (an entry > S is
 *      accepted only when a fresh read of ledgerSeq covers it, so a write
 *      committing between the two reads is never a false alarm);
 *   3. every posting belongs to a member; sums are safe integers; Σ = 0;
 *   4. every member's ledger balance equals the cache;
 *   5. (pairwise reads) summed edges reproduce every balance (B-2).
 * The groups list checks 1, 2 and 4 for the viewer only (one aggregation
 * for all groups). Structural validation of each entry is the full
 * reconciliation's job (Step 4.3).
 *
 * Consistency without a transaction: entries are written in the same
 * transaction as the group's ledgerSeq, so every entry ≤ S is committed
 * and immutable; later commits have sequence > S and are excluded.
 */
const VERIFIED = "verified";
const UNVERIFIED = "unverified";
const LOCKED = "locked";

const HISTORY_PAGE = 20;

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const key = (groupId, memberId) => `${groupId}:${memberId}`;
const seqOf = (group) => group.ledgerSeq || 0;
const cached = (member) => member.balanceMinor || 0;
const iso = (date) => (date ? new Date(date).toISOString() : null);

const direction = (minor) => (minor > 0 ? "owed" : minor < 0 ? "owes" : "settled");

/** Number from an aggregation $sum, or null when it is not a safe integer. */
const safe = (value) => {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
};

/* ------------------------------------------------------------------ */
/* Checks                                                              */
/* ------------------------------------------------------------------ */

/** Checks 1 and 2 (index-only queries on { group, sequence }). */
const sequenceIntact = async (group) => {
  const S = seqOf(group);
  const gid = oid(group._id);
  const [count, lowest, highest] = await Promise.all([
    SplitLedgerEntry.countDocuments({ group: gid, sequence: { $lte: S } }),
    SplitLedgerEntry.findOne({ group: gid }, { sequence: 1 }).sort({ sequence: 1 }).lean(),
    SplitLedgerEntry.findOne({ group: gid }, { sequence: 1 }).sort({ sequence: -1 }).lean(),
  ]);
  if (count !== S) return false;
  if (S > 0 && (!lowest || lowest.sequence !== 1)) return false;
  if (highest && highest.sequence > S) {
    const fresh = await SplitGroup.findById(group._id, { ledgerSeq: 1 }).lean();
    if (!fresh || highest.sequence > seqOf(fresh)) return false;
  }
  return true;
};

/** Σ postings per member with sequence ≤ S → Map(memberId → number | null). */
const groupSums = async (group) => {
  const S = seqOf(group);
  if (S === 0) return new Map();
  const rows = await SplitLedgerEntry.aggregate([
    { $match: { group: oid(group._id), sequence: { $lte: S } } },
    { $unwind: "$postings" },
    { $group: { _id: "$postings.member", balance: { $sum: "$postings.deltaMinor" } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), safe(row.balance)]));
};

/** Σ edges per direction with sequence ≤ S → [{ from, to, amountMinor | null }]. */
const groupEdgeTotals = async (group) => {
  const S = seqOf(group);
  if (S === 0) return [];
  const rows = await SplitLedgerEntry.aggregate([
    { $match: { group: oid(group._id), sequence: { $lte: S } } },
    { $unwind: "$edges" },
    { $group: { _id: { from: "$edges.from", to: "$edges.to" }, total: { $sum: "$edges.amountMinor" } } },
  ]);
  return rows.map((row) => ({ from: String(row._id.from), to: String(row._id.to), amountMinor: safe(row.total) }));
};

/** Checks 3 and 4 on whole-group sums. Returns the failure reason or null. */
const classifySums = (group, sums) => {
  const members = new Map(group.members.map((m) => [String(m._id), m]));
  let total = 0n;
  for (const [memberId, value] of sums) {
    if (!members.has(memberId)) return "reconciliation_failed"; // posting to a non-member (P6)
    if (value === null) return "reconciliation_failed";
    total += BigInt(value);
  }
  if (total !== 0n) return "reconciliation_failed";
  for (const member of group.members) {
    const value = sums.has(String(member._id)) ? sums.get(String(member._id)) : 0;
    if (value !== cached(member)) return "cache_drift";
  }
  return null;
};

/** Check 5: edges reproduce balances. Returns the netted pairs, or null when they don't. */
const verifiedPairs = (edgeTotals, sums) => {
  if (edgeTotals.some((e) => e.amountMinor === null || e.amountMinor <= 0 || e.from === e.to)) return null;
  let pairs;
  try {
    pairs = engine.nettedPairs(edgeTotals);
  } catch {
    return null;
  }
  const flow = new Map();
  for (const p of pairs) {
    flow.set(p.to, (flow.get(p.to) || 0n) + BigInt(p.amountMinor));
    flow.set(p.from, (flow.get(p.from) || 0n) - BigInt(p.amountMinor));
  }
  const ids = new Set([...flow.keys(), ...sums.keys()]);
  for (const id of ids) {
    if ((flow.get(id) || 0n) !== BigInt(sums.get(id) || 0)) return null;
  }
  return pairs;
};

const failed = async (group, reason) => {
  console.error(`[split] BALANCE_VERIFICATION_FAILED group=${group._id} as_of=${seqOf(group)} reason=${reason}`);
  const lock = await lockService.lockForFailure(group._id, reason);
  return { status: UNVERIFIED, asOfSequence: seqOf(group), lock: lock || { state: "locked" } };
};

/**
 * Whole-group verified balances.
 * @returns {{ status, asOfSequence, lock, byMember?: Map, pairs? }}
 */
const verifiedBalances = async (group, { pairwise = false } = {}) => {
  const asOfSequence = seqOf(group);
  if (lockService.isLocked(group)) return { status: LOCKED, asOfSequence, lock: group.financialLock };
  const [intact, sums, edgeTotals] = await Promise.all([
    sequenceIntact(group),
    groupSums(group),
    pairwise ? groupEdgeTotals(group) : Promise.resolve(null),
  ]);
  if (!intact) return failed(group, "reconciliation_failed");
  const reason = classifySums(group, sums);
  if (reason) return failed(group, reason);
  let pairs = null;
  if (pairwise) {
    pairs = verifiedPairs(edgeTotals, sums);
    if (pairs === null) return failed(group, "reconciliation_failed");
  }
  // a lock that committed while we were reading still hides the figures (R7)
  const lockNow = await lockService.readLock(group._id);
  if (lockService.isLocked({ financialLock: lockNow })) return { status: LOCKED, asOfSequence, lock: lockNow };
  return { status: VERIFIED, asOfSequence, lock: lockNow || group.financialLock, byMember: sums, pairs };
};

const isVerified = (result) => result.status === VERIFIED;
const valueOf = (result, memberId) => (isVerified(result) ? result.byMember.get(String(memberId)) || 0 : null);

/* ------------------------------------------------------------------ */
/* Group views and the groups list                                     */
/* ------------------------------------------------------------------ */

/** Replaces every figure of a group view with its verified value (or null). */
const applyToGroupView = (view, result) => {
  const status = result.status;
  const out = { ...view, balanceStatus: status, financialLock: lockService.publicLockView(result.lock) };
  if (view.me) out.me = { ...view.me, balanceMinor: valueOf(result, view.me.memberId), balanceStatus: status };
  if (Array.isArray(view.members) && view.access === "active") {
    out.members = view.members.map((m) => ({ ...m, balanceMinor: valueOf(result, m.id) }));
  }
  return out;
};

/** Group view with verified balances (active or former viewer). */
const verifiedGroupView = async (group, resolved) =>
  applyToGroupView(access.groupView(group, resolved), await verifiedBalances(group));

/** Viewer's Σ postings per group, ONE aggregation → Map(key(group, member) → number | null). */
const viewerSums = async (entries) => {
  const withEntries = entries.filter(({ group }) => seqOf(group) > 0);
  if (withEntries.length === 0) return new Map();
  const memberIds = withEntries.map(({ resolved }) => oid(resolved.member._id));
  const rows = await SplitLedgerEntry.aggregate([
    {
      $match: {
        $or: withEntries.map(({ group, resolved }) => ({
          group: oid(group._id),
          "postings.member": oid(resolved.member._id),
          sequence: { $lte: seqOf(group) },
        })),
      },
    },
    { $unwind: "$postings" },
    { $match: { "postings.member": { $in: memberIds } } },
    { $group: { _id: { group: "$group", member: "$postings.member" }, balance: { $sum: "$postings.deltaMinor" } } },
  ]);
  return new Map(rows.map((row) => [key(row._id.group, row._id.member), safe(row.balance)]));
};

/** "My groups" cards with the viewer's verified balance (checks 1, 2, 4 for the viewer). */
const verifiedSummaries = async (entries) => {
  const unlocked = entries.filter(({ group }) => !lockService.isLocked(group));
  const [sums, intact] = await Promise.all([
    viewerSums(unlocked),
    Promise.all(unlocked.map(({ group }) => sequenceIntact(group))),
  ]);
  const intactById = new Map(unlocked.map(({ group }, i) => [String(group._id), intact[i]]));
  // locks that committed while we were reading still hide the figures (R7): one query
  const lockRows = unlocked.length
    ? await SplitGroup.find({ _id: { $in: unlocked.map(({ group }) => group._id) } }, { financialLock: 1 }).lean()
    : [];
  const lockNow = new Map(lockRows.map((row) => [String(row._id), row.financialLock]));
  const out = [];
  for (const { group, resolved } of entries) {
    const card = access.summaryView(group, resolved);
    const latest = lockNow.get(String(group._id));
    const lock = lockService.isLocked(group) ? group.financialLock : latest;
    if (lockService.isLocked({ financialLock: lock })) {
      out.push({ ...card, myBalanceMinor: null, balanceStatus: LOCKED, financialLock: lockService.publicLockView(lock) });
      continue;
    }
    const k = key(group._id, resolved.member._id);
    const value = sums.has(k) ? sums.get(k) : 0;
    let reason = null;
    if (!intactById.get(String(group._id)) || value === null) reason = "reconciliation_failed";
    else if (value !== cached(resolved.member)) reason = "cache_drift";
    if (reason) {
      const result = await failed(group, reason);
      out.push({ ...card, myBalanceMinor: null, balanceStatus: UNVERIFIED, financialLock: lockService.publicLockView(result.lock) });
      continue;
    }
    out.push({ ...card, myBalanceMinor: value, balanceStatus: VERIFIED, financialLock: lockService.publicLockView(group.financialLock) });
  }
  return out;
};

/* ------------------------------------------------------------------ */
/* Expense write responses (P4)                                        */
/* ------------------------------------------------------------------ */

/**
 * The `balances` block of expense responses: sequence-bounded, verified;
 * former members see only their own row.
 */
const expenseBalancesBlock = async (group, resolved) => {
  const result = await verifiedBalances(group);
  const rows = resolved.level === "active" ? group.members : [resolved.member];
  return {
    result,
    block: {
      asOfSequence: result.asOfSequence,
      source: "ledger",
      balanceStatus: result.status,
      members: rows.map((m) => ({ memberId: String(m._id), balanceMinor: valueOf(result, m._id) })),
    },
  };
};

/* ------------------------------------------------------------------ */
/* GET /groups/:groupId/balances                                       */
/* ------------------------------------------------------------------ */

const VIEWS = Object.freeze(["suggested", "pairwise"]);

const reconciliationState = (group, result) => {
  if (result.status !== VERIFIED) return { state: "under_review", lastReconciledAt: iso(group.lastReconciledAt) };
  const S = seqOf(group);
  const upToDate = S === 0 || (group.lastReconciledSeq || 0) >= S;
  return { state: upToDate ? "verified" : "checking", lastReconciledAt: iso(group.lastReconciledAt) };
};

const memberStatus = (member) => member.status;

const pairRow = (byId) => (p) => ({
  fromMemberId: p.from,
  toMemberId: p.to,
  amountMinor: p.amountMinor,
  involvesFormerMember: [p.from, p.to].some((id) => !byId.has(id) || byId.get(id).status !== "active"),
});

const balancesResponse = async (group, resolved, { view } = {}) => {
  if (view !== undefined && !VIEWS.includes(view)) throw validationError("view", 'view must be "suggested" or "pairwise".');
  const result = await verifiedBalances(group, { pairwise: true });
  const verified = isVerified(result);
  const byId = new Map(group.members.map((m) => [String(m._id), m]));
  const viewerId = String(resolved.member._id);
  const own = (row) => resolved.level === "active" || row.fromMemberId === viewerId || row.toMemberId === viewerId;
  const visibleMembers = resolved.level === "active" ? group.members : [resolved.member];

  const balances = visibleMembers.map((m) => {
    const value = valueOf(result, m._id);
    return { memberId: String(m._id), status: memberStatus(m), balanceMinor: value, direction: value === null ? null : direction(value) };
  });

  let suggestedPayments = [];
  let pairwiseBreakdown = [];
  if (verified) {
    const all = group.members.map((m) => ({ memberId: String(m._id), balanceMinor: valueOf(result, m._id) }));
    // ledger members missing from the group cannot occur here: classifySums refused them
    suggestedPayments = engine
      .simplify(all)
      .map((t) => ({ fromMemberId: t.from, toMemberId: t.to, amountMinor: t.amountMinor }))
      .filter(own);
    pairwiseBreakdown = result.pairs.map(pairRow(byId)).filter(own);
  }

  const preferred = group.settings && group.settings.simplifyDebts === false ? "pairwise" : "suggested";
  return {
    currency: group.currency,
    asOfSequence: result.asOfSequence,
    source: "ledger",
    balanceStatus: result.status,
    reconciliation: reconciliationState(group, result),
    financialLock: lockService.publicLockView(result.lock),
    balances,
    suggestedPayments,
    pairwiseBreakdown,
    defaultView: view || preferred,
    // Phase 5: shown alongside, never subtracted from a balance (financial rules §5.3, §6); empty unless verified
    pendingSettlements: await require("./settlement.service").pendingForBalances(group, resolved, verified),
  };
};

/* ------------------------------------------------------------------ */
/* GET /groups/:groupId/balances/:memberId                             */
/* ------------------------------------------------------------------ */

const encodeCursor = (sequence) => Buffer.from(`seq:${sequence}`).toString("base64url");
const decodeCursor = (cursor, S) => {
  const text = typeof cursor === "string" && cursor.length <= 40 ? Buffer.from(cursor, "base64url").toString("utf8") : "";
  const match = /^seq:([1-9][0-9]{0,14})$/.exec(text);
  const sequence = match ? Number(match[1]) : NaN;
  if (!Number.isSafeInteger(sequence) || sequence > S + 1) throw validationError("cursor", "Invalid cursor.");
  return sequence;
};

/** Σ of one member's postings with sequence ≤ upTo (index { group, postings.member, sequence }). */
const memberSumUpTo = async (group, memberId, upTo) => {
  const rows = await SplitLedgerEntry.aggregate([
    { $match: { group: oid(group._id), "postings.member": oid(memberId), sequence: { $lte: upTo } } },
    { $unwind: "$postings" },
    { $match: { "postings.member": oid(memberId) } },
    { $group: { _id: null, balance: { $sum: "$postings.deltaMinor" } } },
  ]);
  return rows.length === 0 ? 0 : safe(rows[0].balance);
};

const memberDetail = async (group, resolved, memberIdText, { cursor } = {}) => {
  const memberId = String(memberIdText);
  const target = /^[a-f0-9]{24}$/.test(memberId) ? group.members.find((m) => String(m._id) === memberId) : null;
  const visible = target && (resolved.level === "active" || String(resolved.member._id) === memberId);
  if (!visible) throw new SplitError(404, "NOT_FOUND", "Member not found.");

  const result = await verifiedBalances(group, { pairwise: true });
  const verified = isVerified(result);
  const S = result.asOfSequence;
  const before = cursor === undefined ? S + 1 : decodeCursor(cursor, S);

  const rows = await SplitLedgerEntry.find(
    { group: oid(group._id), "postings.member": oid(memberId), sequence: { $lt: before, $lte: S } },
    { sequence: 1, kind: 1, source: 1, postings: 1, createdAt: 1 }
  )
    .sort({ sequence: -1 })
    .limit(HISTORY_PAGE + 1)
    .lean();
  const page = rows.slice(0, HISTORY_PAGE);

  const expenseIds = [...new Set(page.filter((e) => e.source && e.source.type === "expense").map((e) => String(e.source.id)))];
  const expenses = expenseIds.length
    ? await SplitExpense.find({ _id: { $in: expenseIds.map(oid) }, group: oid(group._id) }, { description: 1 }).lean()
    : [];
  const descriptions = new Map(expenses.map((e) => [String(e._id), e.description]));

  let running = null;
  if (verified && page.length > 0) {
    running = await memberSumUpTo(group, memberId, page[0].sequence);
    if (running === null) {
      const failure = await failed(group, "reconciliation_failed");
      return memberDetailView(group, target, failure, [], [], null);
    }
  }
  const history = page.map((entry) => {
    const delta = entry.postings.filter((p) => String(p.member) === memberId).reduce((total, p) => total + p.deltaMinor, 0);
    const item = {
      sequence: entry.sequence,
      kind: entry.kind,
      expenseId: entry.source && entry.source.type === "expense" ? String(entry.source.id) : null,
      description: entry.source && entry.source.type === "expense" ? descriptions.get(String(entry.source.id)) || null : null,
      deltaMinor: verified ? delta : null,
      runningBalanceMinor: verified ? running : null,
      createdAt: iso(entry.createdAt),
    };
    if (verified) running -= delta;
    return item;
  });
  const byId = new Map(group.members.map((m) => [String(m._id), m]));
  const pairs = verified
    ? result.pairs.map(pairRow(byId)).filter((p) => p.fromMemberId === memberId || p.toMemberId === memberId)
    : [];
  return memberDetailView(group, target, result, pairs, history, rows.length > HISTORY_PAGE ? encodeCursor(page[page.length - 1].sequence) : null);
};

const memberDetailView = (group, target, result, pairwise, history, nextCursor) => {
  const value = valueOf(result, target._id);
  return {
    currency: group.currency,
    asOfSequence: result.asOfSequence,
    source: "ledger",
    balanceStatus: result.status,
    financialLock: lockService.publicLockView(result.lock),
    member: {
      memberId: String(target._id),
      status: memberStatus(target),
      balanceMinor: value,
      direction: value === null ? null : direction(value),
    },
    pairwiseBreakdown: pairwise,
    history: { items: history, nextCursor },
  };
};

module.exports = {
  verifiedBalances,
  verifiedGroupView,
  verifiedSummaries,
  expenseBalancesBlock,
  balancesResponse,
  memberDetail,
  VERIFIED,
  UNVERIFIED,
  LOCKED,
};
