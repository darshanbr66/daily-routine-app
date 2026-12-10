const mongoose = require("mongoose");

const SplitGroup = require("../../models/split/SplitGroup");
const SplitExpense = require("../../models/split/SplitExpense");
const SplitExpenseRevision = require("../../models/split/SplitExpenseRevision");
const SplitLedgerEntry = require("../../models/split/SplitLedgerEntry");
const { SplitError, financialError, invariantError, validationError } = require("../../utils/split/SplitError");
const engine = require("./engine");
const { runFinanceTransaction } = require("./transaction");
const { gate, lockedError } = require("./groupGate");
const activity = require("./activity.service");
const ledger = require("./ledger.service");
const lockService = require("./lock.service");
const access = require("./access.service");
const groups = require("./group.service");
const { can } = require("./permissions");
const { expenseView, presentExpense, presentRevision, snapshotOf, involves } = require("./expenseView");
const { redactExpenseView } = require("./redaction");
const balances = require("./balance.service");
const { readExpense, readVersion, normalizeDescription } = require("./expenseInput");
const v = require("./validation");

/**
 * Group expenses: create, edit, delete, restore, list, view, revisions
 * (financial rules §10, §11.5; backend architecture §6.1–6.2).
 *
 * Every write is ONE runFinanceTransaction: idempotency record → group
 * gate (financial, reserves ledger sequence numbers) → checks on fresh
 * data → ledger entries + cached balances (ledger.service) → expense →
 * revision → activity → expenseCount. Any failure rolls back all of it.
 * The engine is the only calculator; nothing here does money arithmetic
 * except comparing integers.
 */
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
const oid = (id) => new mongoose.Types.ObjectId(String(id));

const notFound = () => new SplitError(404, "NOT_FOUND", "Expense not found.");

/** Locks the group when a ledger invariant failed (financial rules §11.7). */
const withLedgerLock = async (groupId, run) => {
  try {
    return await run();
  } catch (error) {
    if (error && error.cacheDrift) throw lockedError(await lockService.lockForFailure(groupId, "cache_drift"));
    // write-path integrity checks (ledger.service, Step 4.4): 423 with the public reference only
    if (error && error.integrityLock) throw lockedError(await lockService.lockForFailure(groupId, error.integrityLock));
    if (error && error.ledgerInvariant) await lockService.lockForFailure(groupId, "ledger_invariant");
    await redactConflict(groupId, error);
    throw error;
  }
};

/**
 * EXPENSE_CONFLICT carries the current expense (details.current). It is
 * built inside the transaction, where the gate proved the group unlocked;
 * if the group is locked by the time the error is sent, the figures go
 * (R7, S6).
 */
const redactConflict = async (groupId, error) => {
  if (!error || error.code !== "EXPENSE_CONFLICT" || !error.details || !error.details.current) return;
  const lock = await lockService.readLock(groupId).catch(() => ({ state: "locked" }));
  if (lock && lock.state === "locked") error.details = { ...error.details, current: redactExpenseView(error.details.current) };
};

/* ------------------------------------------------------------------ */
/* Member rules (FR-3.4, financial rules §9 #9/#10)                    */
/* ------------------------------------------------------------------ */

const amountsByMember = (payers, shares) => {
  const map = new Map();
  const row = (id) => {
    if (!map.has(id)) map.set(id, { paid: 0, share: 0 });
    return map.get(id);
  };
  payers.forEach((p) => (row(String(p.memberId || p.member)).paid = p.paidMinor));
  shares.forEach((s) => (row(String(s.memberId || s.member)).share = s.shareMinor));
  return map;
};

const isActiveMember = (member) => member.status === "active" && !member.anonymized;

/**
 * Every payer/participant must be a member of the group and active.
 * In an edit a former member may stay only with exactly the same paid
 * amount and share; dropping them or changing them is MEMBER_INACTIVE.
 */
const assertMembers = (group, computed, previous = null) => {
  const byId = new Map(group.members.map((m) => [String(m._id), m]));
  const next = amountsByMember(computed.payers, computed.shares);
  const before = previous ? amountsByMember(previous.payers, previous.shares) : new Map();

  for (const [memberId, amounts] of next) {
    const member = byId.get(memberId);
    if (!member) {
      throw financialError("MEMBER_NOT_IN_GROUP", "Everyone in the expense must be a member of this group.", { memberId });
    }
    if (!isActiveMember(member)) {
      const old = before.get(memberId);
      if (!old || old.paid !== amounts.paid || old.share !== amounts.share) {
        throw financialError("MEMBER_INACTIVE", `${member.displayName} has left the group, so their amounts can't change.`, { memberId });
      }
    }
  }
  for (const [memberId] of before) {
    const member = byId.get(memberId);
    if (member && !isActiveMember(member) && !next.has(memberId)) {
      throw financialError("MEMBER_INACTIVE", `${member.displayName} has left the group, so they can't be removed from this expense.`, { memberId });
    }
  }
  return byId;
};

/** Delete/restore change every involved member's balance: all must be active. */
const assertAllActive = (group, expense) => {
  const byId = new Map(group.members.map((m) => [String(m._id), m]));
  for (const memberId of amountsByMember(expense.payers, expense.shares).keys()) {
    const member = byId.get(memberId);
    if (!member || !isActiveMember(member)) {
      throw financialError("MEMBER_INACTIVE", "Someone in this expense has left the group, so its amounts can't change.", { memberId });
    }
  }
};

const toDocs = (byId, computed) => ({
  payers: computed.payers.map((p) => ({ member: oid(p.memberId), user: byId.get(p.memberId).user || null, paidMinor: p.paidMinor })),
  shares: computed.shares.map((s) => ({ member: oid(s.memberId), user: byId.get(s.memberId).user || null, shareMinor: s.shareMinor })),
});

const involvedIds = (...lists) => {
  const ids = new Set();
  for (const list of lists) for (const row of list) ids.add(String(row.memberId || row.member));
  return [...ids].map(oid);
};

/* ------------------------------------------------------------------ */
/* Probable duplicates (financial rules §11.3, final)                  */
/* ------------------------------------------------------------------ */

const payerSetKey = (payers) => payers.map((p) => String(p.memberId || p.member)).sort().join(",");

const assertNotDuplicate = async (session, groupId, fields, computed) => {
  const since = new Date(Date.now() - DUPLICATE_WINDOW_MS);
  const candidates = await SplitExpense.find(
    { group: groupId, status: "active", amountMinor: computed.amountMinor, expenseDate: fields.expenseDate, createdAt: { $gte: since } },
    { description: 1, payers: 1, createdAt: 1 },
    { session }
  ).lean();
  const description = normalizeDescription(fields.description);
  const payers = payerSetKey(computed.payers);
  const match = candidates.find((c) => normalizeDescription(c.description) === description && payerSetKey(c.payers) === payers);
  if (match) {
    throw new SplitError(409, "POSSIBLE_DUPLICATE", "This looks like an expense that was just added. Save it anyway?", {
      duplicateOf: { id: String(match._id), description: match.description, createdAt: match.createdAt.toISOString() },
    });
  }
};

/* ------------------------------------------------------------------ */
/* Shared pieces                                                       */
/* ------------------------------------------------------------------ */

const currencyMatches = (group, computed) => {
  if (computed.currency !== group.currency) {
    throw financialError("CURRENCY_MISMATCH", `This group uses ${group.currency}.`, { currency: computed.currency, groupCurrency: group.currency });
  }
};

const loadForWrite = async (session, groupId, expenseId) => {
  const expense = await SplitExpense.findOne({ _id: expenseId, group: groupId }, null, { session }).lean();
  if (!expense) throw notFound();
  return expense;
};

const conflict = (expense, group, actor) =>
  new SplitError(409, "EXPENSE_CONFLICT", "Someone changed this expense while you were editing.", {
    current: { ...expenseView(expense, group, { level: "active", member: actor }), financialsHidden: false },
  });

const assertCanEdit = (group, actor, expense) => {
  if (!can.editExpense(group, actor, expense)) {
    throw new SplitError(403, "FORBIDDEN_ROLE", "Only active members of this group can change its expenses.");
  }
};

const writeRevision = (session, expense, { action, actorUser, actor, reason = null }) =>
  SplitExpenseRevision.create(
    [
      {
        expense: expense._id,
        group: expense.group,
        version: expense.version,
        action,
        snapshot: snapshotOf(expense),
        actorUser,
        actorMember: actor._id,
        actorRole: actor.role,
        reason,
      },
    ],
    { session }
  );

const writeActivity = (session, { group, user, actor, action, expense, fromAmountMinor = null, involved }) =>
  activity.record(session, {
    group: group._id,
    actorUser: user.id,
    actorMember: actor._id,
    action,
    target: { type: "expense", id: expense._id, version: expense.version },
    summary: { description: expense.description, amountMinor: expense.amountMinor, fromAmountMinor },
    involvedMembers: involved,
    sequenceAfter: group.ledgerSeq,
  });

/**
 * The response after a write (or a replay): current expense + verified,
 * sequence-bounded balances (P4). Locked or unverified → the expense is
 * redacted and the balances carry no figures (R7).
 */
const resultFor = async (user, groupId, expenseId) => {
  const [expense, group] = await Promise.all([
    SplitExpense.findOne({ _id: expenseId, group: groupId }).lean(),
    SplitGroup.findById(groupId).lean(),
  ]);
  const resolved = access.resolveAccess(group, user.id);
  if (!expense || !resolved) throw notFound();
  if (resolved.level !== "active" && !involves(expense, resolved.member._id)) throw notFound();
  const { result, block } = await balances.expenseBalancesBlock(group, resolved);
  const hidden = result.status !== balances.VERIFIED;
  return { expense: presentExpense(expense, group, resolved, { hidden }), balances: block };
};

/** Fresh lock state, read after the data it guards (a lock that lands meanwhile still hides it). */
const hiddenNow = async (groupId) => lockService.isLocked({ financialLock: await lockService.readLock(groupId) });

/* ------------------------------------------------------------------ */
/* Create                                                              */
/* ------------------------------------------------------------------ */

const createExpense = async (user, groupId, body, idempotency) => {
  const input = readExpense(body);
  const expenseId = idempotency.resourceId;

  const outcome = await withLedgerLock(groupId, () =>
    runFinanceTransaction({ idempotency }, async (session) => {
      const group = await gate(groupId, session, { financial: true, ledgerEntries: 1 });
      const actor = groups.actorIn(group, user.id);
      currencyMatches(group, input.computed);
      const byId = assertMembers(group, input.computed);
      if (!input.confirmDuplicate) await assertNotDuplicate(session, group._id, input.fields, input.computed);

      const [entry] = await ledger.append(
        session,
        group,
        [ledger.expenseEntry({ expenseId, version: 1, nets: input.computed.nets })],
        user.id
      );
      const [expense] = await SplitExpense.create(
        [
          {
            _id: expenseId,
            group: group._id,
            createdBy: user.id,
            createdByMember: actor._id,
            updatedBy: user.id,
            ...input.fields,
            currency: input.computed.currency,
            amountMinor: input.computed.amountMinor,
            ...toDocs(byId, input.computed),
            splitMethod: input.computed.splitMethod,
            splitInput: input.splitInput,
            splitDetails: input.computed.details,
            version: 1,
            currentLedgerEntry: entry._id,
            idempotencyKey: idempotency.rawKey,
          },
        ],
        { session }
      );
      await writeRevision(session, expense, { action: "created", actorUser: user.id, actor });
      await writeActivity(session, {
        group,
        user,
        actor,
        action: "expense_created",
        expense,
        involved: involvedIds(input.computed.payers, input.computed.shares),
      });
      await SplitGroup.updateOne({ _id: group._id }, { $inc: { expenseCount: 1 } }, { session });
      return { ref: { id: expenseId, v: 1, s: 201 } };
    })
  );
  const id = outcome.replayed ? outcome.record.r.id : expenseId;
  return { replayed: Boolean(outcome.replayed), ...(await resultFor(user, groupId, id)) };
};

/* ------------------------------------------------------------------ */
/* Edit (reversal + new entry, also for descriptive-only edits — D6)   */
/* ------------------------------------------------------------------ */

const updateExpense = async (user, groupId, expenseId, body, idempotency) => {
  const input = readExpense(body, { edit: true });

  const outcome = await withLedgerLock(groupId, () =>
    runFinanceTransaction({ idempotency }, async (session) => {
      const group = await gate(groupId, session, { financial: true, ledgerEntries: 2 });
      const actor = groups.actorIn(group, user.id);
      const current = await loadForWrite(session, group._id, expenseId);
      if (current.status !== "active") throw new SplitError(409, "EXPENSE_DELETED", "This expense was deleted. Restore it first.");
      assertCanEdit(group, actor, current);
      if (current.version !== input.version) throw conflict(current, group, actor);
      currencyMatches(group, input.computed);
      const byId = assertMembers(group, input.computed, current);

      const stored = await SplitLedgerEntry.findById(current.currentLedgerEntry, null, { session }).lean();
      if (!stored || String(stored.source.id) !== String(current._id) || stored.source.version !== current.version) {
        throw ledger.ledgerInvariant("The expense's current ledger entry is missing or doesn't match.");
      }
      const nextVersion = current.version + 1;
      const [, entry] = await ledger.append(
        session,
        group,
        [ledger.reversalOf(stored), ledger.expenseEntry({ expenseId: current._id, version: nextVersion, nets: input.computed.nets })],
        user.id
      );

      const docs = toDocs(byId, input.computed);
      const set = {
        ...input.fields,
        amountMinor: input.computed.amountMinor,
        payers: docs.payers,
        shares: docs.shares,
        splitMethod: input.computed.splitMethod,
        splitInput: input.splitInput,
        splitDetails: input.computed.details,
        version: nextVersion,
        currentLedgerEntry: entry._id,
        updatedBy: user.id,
        ...resolvedBy(current, actor, "Resolved by editing the expense"),
      };
      const result = await SplitExpense.updateOne(
        { _id: current._id, group: group._id, status: "active", version: current.version },
        { $set: set },
        { session, runValidators: true }
      );
      if (result.matchedCount !== 1) throw conflict(current, group, actor);

      const updated = { ...current, ...set };
      await writeRevision(session, updated, { action: "updated", actorUser: user.id, actor, reason: input.reason });
      await writeActivity(session, {
        group,
        user,
        actor,
        action: "expense_updated",
        expense: updated,
        fromAmountMinor: current.amountMinor,
        involved: involvedIds(current.payers, current.shares, input.computed.payers, input.computed.shares),
      });
      return { ref: { id: current._id, v: nextVersion } };
    })
  );
  return { replayed: Boolean(outcome.replayed), ...(await resultFor(user, groupId, expenseId)) };
};

/* ------------------------------------------------------------------ */
/* Delete (reversal) and restore (new entry)                           */
/* ------------------------------------------------------------------ */

const deleteExpense = async (user, groupId, expenseId, versionText, idempotency) => {
  if (typeof versionText !== "string" || !/^[1-9][0-9]{0,8}$/.test(versionText)) {
    throw validationError("version", "Send ?version=<current version>.");
  }
  const version = readVersion(Number(versionText));

  const outcome = await withLedgerLock(groupId, () =>
    runFinanceTransaction({ idempotency }, async (session) => {
      const group = await gate(groupId, session, { financial: true, ledgerEntries: 1 });
      const actor = groups.actorIn(group, user.id);
      const current = await loadForWrite(session, group._id, expenseId);
      assertCanEdit(group, actor, current);
      if (current.status !== "active") throw new SplitError(409, "EXPENSE_DELETED", "This expense is already deleted.");
      if (current.version !== version) throw conflict(current, group, actor);
      assertAllActive(group, current);

      const stored = await SplitLedgerEntry.findById(current.currentLedgerEntry, null, { session }).lean();
      if (!stored || String(stored.source.id) !== String(current._id) || stored.source.version !== current.version) {
        throw ledger.ledgerInvariant("The expense's current ledger entry is missing or doesn't match.");
      }
      await ledger.append(session, group, [ledger.reversalOf(stored)], user.id);

      const now = new Date();
      const set = { status: "deleted", version: current.version + 1, currentLedgerEntry: null, deletedAt: now, deletedBy: user.id, updatedBy: user.id, ...resolvedBy(current, actor, "Resolved by deleting the expense") };
      const result = await SplitExpense.updateOne({ _id: current._id, status: "active", version: current.version }, { $set: set }, { session });
      if (result.matchedCount !== 1) throw conflict(current, group, actor);
      const updated = { ...current, ...set };
      await writeRevision(session, updated, { action: "deleted", actorUser: user.id, actor });
      await writeActivity(session, { group, user, actor, action: "expense_deleted", expense: updated, involved: involvedIds(current.payers, current.shares) });
      await SplitGroup.updateOne({ _id: group._id }, { $inc: { expenseCount: -1 } }, { session });
      return { ref: { id: current._id, v: updated.version } };
    })
  );
  return { replayed: Boolean(outcome.replayed), ...(await resultFor(user, groupId, expenseId)) };
};

const restoreExpense = async (user, groupId, expenseId, body, idempotency) => {
  v.requireBody(body, "body", ["version"], ["version"]);
  const version = readVersion(body.version);

  const outcome = await withLedgerLock(groupId, () =>
    runFinanceTransaction({ idempotency }, async (session) => {
      const group = await gate(groupId, session, { financial: true, ledgerEntries: 1 });
      const actor = groups.actorIn(group, user.id);
      const current = await loadForWrite(session, group._id, expenseId);
      assertCanEdit(group, actor, current);
      if (current.status !== "deleted") throw new SplitError(409, "EXPENSE_NOT_DELETED", "This expense isn't deleted.");
      if (current.version !== version) throw conflict(current, group, actor);
      assertAllActive(group, current);

      // recompute with the engine from the stored input (deterministic) and prove it matches
      const computed = engine.computeExpense({
        amountMinor: current.amountMinor,
        currency: current.currency,
        payers: current.payers.map((p) => ({ memberId: String(p.member), paidMinor: p.paidMinor })),
        splitMethod: current.splitMethod,
        splitInput: current.splitInput,
      });
      const storedShares = current.shares.map((s) => ({ memberId: String(s.member), shareMinor: s.shareMinor }));
      try {
        engine.assertClientSharesMatch(computed.shares, storedShares);
      } catch {
        throw invariantError("Stored shares don't match a recalculation of the stored input.");
      }

      const nextVersion = current.version + 1;
      const [entry] = await ledger.append(session, group, [ledger.expenseEntry({ expenseId: current._id, version: nextVersion, nets: computed.nets })], user.id);
      const set = { status: "active", version: nextVersion, currentLedgerEntry: entry._id, deletedAt: null, deletedBy: null, updatedBy: user.id };
      const result = await SplitExpense.updateOne({ _id: current._id, status: "deleted", version: current.version }, { $set: set }, { session });
      if (result.matchedCount !== 1) throw conflict(current, group, actor);
      const updated = { ...current, ...set };
      await writeRevision(session, updated, { action: "restored", actorUser: user.id, actor });
      await writeActivity(session, { group, user, actor, action: "expense_restored", expense: updated, involved: involvedIds(current.payers, current.shares) });
      await SplitGroup.updateOne({ _id: group._id }, { $inc: { expenseCount: 1 } }, { session });
      return { ref: { id: current._id, v: nextVersion } };
    })
  );
  return { replayed: Boolean(outcome.replayed), ...(await resultFor(user, groupId, expenseId)) };
};

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Dispute flags (Phase 5; financial rules §11.6.3; ADR-024)            */
/* ------------------------------------------------------------------ */

/** Edit/delete of a flagged expense resolves its flag (in the same update). */
function resolvedBy(current, actor, resolution) {
  if (!current.dispute || !current.dispute.flagged) return {};
  return { "dispute.flagged": false, "dispute.resolvedByMember": actor._id, "dispute.resolution": resolution, "dispute.resolvedAt": new Date() };
}

/**
 * POST …/expenses/:id/flag { reason } — an active member involved in the
 * expense (payer or participant). POST …/resolve-flag { note } — any
 * active member. No financial effect: `version`, the ledger and balances
 * are untouched, so it is allowed while the group is locked (FL-2).
 * Activity `expense_flagged` / `expense_flag_resolved`; notifications to
 * the creator and admins arrive with Phase 6.
 */
const setFlag = (flagging) => async (user, groupId, expenseIdText, body) => {
  const expenseId = v.objectId(expenseIdText, "Expense");
  v.requireBody(body || {}, "body", [flagging ? "reason" : "note"], [flagging ? "reason" : "note"]);
  const text = v.text((body || {})[flagging ? "reason" : "note"], flagging ? "reason" : "note", { min: 3, max: 300 });
  await runFinanceTransaction({}, async (session) => {
    const group = await gate(groupId, session);
    const actor = groups.actorIn(group, user.id);
    const current = await SplitExpense.findOne({ _id: expenseId, group: group._id }, null, { session }).lean();
    if (!current) throw notFound();
    const flagged = Boolean(current.dispute && current.dispute.flagged);
    if (flagging) {
      if (current.status !== "active") throw new SplitError(409, "EXPENSE_NOT_ACTIVE", "Only active expenses can be flagged.");
      if (!involves(current, actor._id)) throw new SplitError(403, "NOT_INVOLVED", "Only people who paid or took part can flag this expense.");
      if (flagged) throw new SplitError(409, "ALREADY_FLAGGED", "This expense is already flagged.");
    } else if (!flagged) throw new SplitError(409, "NOT_FLAGGED", "This expense isn't flagged.");
    const now = new Date();
    const set = flagging
      ? { dispute: { flagged: true, byMember: actor._id, reason: text, at: now, resolvedByMember: null, resolution: null, resolvedAt: null } }
      : { "dispute.flagged": false, "dispute.resolvedByMember": actor._id, "dispute.resolution": text, "dispute.resolvedAt": now };
    const result = await SplitExpense.updateOne({ _id: current._id, version: current.version, "dispute.flagged": flagging ? { $ne: true } : true }, { $set: set }, { session });
    if (result.matchedCount !== 1) throw new SplitError(409, "EXPENSE_CONFLICT", "This expense changed. Reload and try again.");
    await activity.record(session, {
      group: group._id,
      actorUser: user.id,
      actorMember: actor._id,
      action: flagging ? "expense_flagged" : "expense_flag_resolved",
      target: { type: "expense", id: current._id, version: current.version },
      summary: { description: current.description },
      involvedMembers: involvedIds(current.payers, current.shares),
      sequenceAfter: group.ledgerSeq,
    });
    return {};
  });
  return { replayed: false, ...(await resultFor(user, groupId, expenseId)) };
};
const flagExpense = setFlag(true);
const resolveFlag = setFlag(false);

const encodeCursor = (expense) => Buffer.from(`${expense.expenseDate}|${expense._id}`).toString("base64url");
const decodeCursor = (cursor) => {
  const text = typeof cursor === "string" && cursor.length <= 80 ? Buffer.from(cursor, "base64url").toString("utf8") : "";
  const match = /^(\d{4}-\d{2}-\d{2})\|([a-f0-9]{24})$/.exec(text);
  if (!match) throw validationError("cursor", "Invalid cursor.");
  return { expenseDate: match[1], id: oid(match[2]) };
};

const readLimit = (value) => {
  if (value === undefined) return 20;
  if (typeof value !== "string" || !/^[1-9][0-9]?$/.test(value) || Number(value) > 50) {
    throw validationError("limit", "limit must be 1–50.");
  }
  return Number(value);
};

/** Involvement filter for former members (security §3.3). */
const involvementFilter = (memberId) => ({ $or: [{ "payers.member": memberId }, { "shares.member": memberId }] });

const listExpenses = async (req) => {
  const { groupId, group, access: viewer } = req.split;
  const { cursor, limit: limitText, includeDeleted } = req.query;
  if (includeDeleted !== undefined && includeDeleted !== "true" && includeDeleted !== "false") {
    throw validationError("includeDeleted", "includeDeleted must be true or false.");
  }
  const limit = readLimit(limitText);
  const and = [{ group: groupId }];
  if (includeDeleted !== "true") and.push({ status: "active" });
  if (viewer.level !== "active") and.push(involvementFilter(viewer.member._id));
  if (cursor !== undefined) {
    const at = decodeCursor(cursor);
    and.push({ $or: [{ expenseDate: { $lt: at.expenseDate } }, { expenseDate: at.expenseDate, _id: { $lt: at.id } }] });
  }
  const rows = await SplitExpense.find({ $and: and }).sort({ expenseDate: -1, _id: -1 }).limit(limit + 1).lean();
  const hidden = await hiddenNow(groupId);
  const items = rows.slice(0, limit).map((expense) => presentExpense(expense, group, viewer, { hidden }));
  return { items, nextCursor: rows.length > limit ? encodeCursor(rows[limit - 1]) : null };
};

/** One expense, or 404 (also for former members it doesn't involve). */
const loadReadable = async (req, expenseIdText) => {
  const { groupId, access: viewer } = req.split;
  const expenseId = v.objectId(expenseIdText, "Expense");
  const expense = await SplitExpense.findOne({ _id: expenseId, group: groupId }).lean();
  if (!expense) throw notFound();
  if (viewer.level !== "active" && !involves(expense, viewer.member._id)) throw notFound();
  return expense;
};

const getExpense = async (req, expenseIdText) => {
  const expense = await loadReadable(req, expenseIdText);
  const hidden = await hiddenNow(req.split.groupId);
  return presentExpense(expense, req.split.group, req.split.access, { hidden });
};

const listRevisions = async (req, expenseIdText) => {
  const expense = await loadReadable(req, expenseIdText);
  const revisions = await SplitExpenseRevision.find({ expense: expense._id }).sort({ version: 1 }).lean();
  const hidden = await hiddenNow(req.split.groupId);
  return revisions.map((revision) => presentRevision(revision, { hidden }));
};

module.exports = {
  flagExpense,
  resolveFlag,
  createExpense,
  updateExpense,
  deleteExpense,
  restoreExpense,
  listExpenses,
  getExpense,
  listRevisions,
  loadReadable,
  resultFor,
  hiddenNow,
  withLedgerLock,
  assertMembers,
};
