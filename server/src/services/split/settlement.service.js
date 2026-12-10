const mongoose = require("mongoose");

const SplitGroup = require("../../models/split/SplitGroup");
const SplitSettlement = require("../../models/split/SplitSettlement");
const SplitSettlementTransition = require("../../models/split/SplitSettlementTransition");
const { SplitError, validationError } = require("../../utils/split/SplitError");
const engine = require("./engine");
const { runFinanceTransaction } = require("./transaction");
const { gate, lockedError } = require("./groupGate");
const activity = require("./activity.service");
const ledger = require("./ledger.service");
const lockService = require("./lock.service");
const access = require("./access.service");
const groups = require("./group.service");
const balances = require("./balance.service");
const v = require("./validation");
const outbox = require("./outbox.service");

/**
 * Settlements (Phase 5; financial rules §5.3, §7, §11.6; ADR-008, ADR-025).
 *
 *   payment    any active member records; the RECEIVER confirms
 *   waiver     the debtor requests or the creditor records; the CREDITOR confirms
 *   reversal   P or R of a confirmed payment/waiver requests; the OTHER one confirms
 *
 * Every settlement starts `pending` and changes no balance (SL-1). Only the
 * stored confirmerMember confirms or rejects (SL-2); only the documented
 * canceller cancels (§7.3); nothing is ever confirmed, cancelled or expired
 * automatically (SL-7). A confirmation posts exactly one ledger entry in
 * the same transaction (SL-10) through ledger.append, with all write-path
 * integrity checks. Every transition writes an immutable transition record
 * and an activity record in that transaction.
 *
 * Every settlement write goes through the FINANCIAL group gate: while the
 * group is locked it answers 423 (FL-1, FL-2; ADR-025). Amount limits
 * (§7.1) are checked at creation against the cached balances and re-checked
 * at confirmation (SL-6) against the balances the ledger append has just
 * verified (check C), so a confirmation can never rely on a drifted cache.
 *
 * "Outstanding debt from payer to receiver" (ADR-025) = min(payer's debt,
 * receiver's credit) over confirmed group balances — pairwise rows are not
 * debts (phase-4 plan §9.2). Every suggested payment satisfies it.
 *
 * Reminders (Phase 6.1): manual `remind` (recorder, payer or requester;
 * at most once per 24 h and 10 in total) and automatic ones 3, 7 and 30
 * days after recording, through the outbox. Neither ever changes state.
 */
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const notFound = () => new SplitError(404, "NOT_FOUND", "Settlement not found.");
const state = (current) => new SplitError(409, "SETTLEMENT_STATE", "This settlement has already been resolved.", { currentStatus: current });

/* ------------------------------------------------------------------ */
/* Input                                                               */
/* ------------------------------------------------------------------ */

const readAmount = (value, currencyCode) => {
  const currency = engine.getCurrency(currencyCode);
  if (!Number.isSafeInteger(value) || value <= 0 || (currency && value > currency.maxMinor)) {
    throw new SplitError(422, "INVALID_AMOUNT", "Enter an amount greater than zero.", { field: "amountMinor" });
  }
  return value;
};

const readDate = (value, field) => {
  if (value === undefined || value === null || value === "") return new Date().toISOString().slice(0, 10);
  if (typeof value !== "string" || !DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    throw validationError(field, `${field} must be a date (YYYY-MM-DD).`);
  }
  return value;
};

const readReason = (body) => {
  v.requireBody(body, "body", ["reason"], ["reason"]);
  const reason = v.text(body.reason, "reason", { min: 3, max: 300 });
  return reason;
};

const readFlag = (value, field) => (value === undefined ? false : v.bool(value, field));

const readPayment = (body) => {
  v.requireBody(body, "body", ["fromMemberId", "toMemberId", "amountMinor", "currency", "method", "reference", "note", "settledOn", "allowOverpayment", "confirmNow"], ["fromMemberId", "toMemberId", "amountMinor", "currency"]);
  return {
    from: v.bodyObjectId(body.fromMemberId, "fromMemberId"),
    to: v.bodyObjectId(body.toMemberId, "toMemberId"),
    amountMinor: body.amountMinor,
    currency: v.text(body.currency, "currency", { max: 3 }),
    method: body.method === undefined ? "other" : v.oneOf(body.method, "method", SplitSettlement.METHODS),
    reference: body.reference === undefined ? "" : v.text(body.reference, "reference", { min: 0, max: 60 }),
    note: body.note === undefined ? "" : v.text(body.note, "note", { min: 0, max: 300 }),
    settledOn: readDate(body.settledOn, "settledOn"),
    allowOverpayment: readFlag(body.allowOverpayment, "allowOverpayment"),
    confirmNow: readFlag(body.confirmNow, "confirmNow"),
  };
};

const readWaiver = (body) => {
  v.requireBody(body, "body", ["debtorMemberId", "creditorMemberId", "amountMinor", "currency", "note", "confirmNow"], ["debtorMemberId", "creditorMemberId", "amountMinor", "currency"]);
  return {
    debtor: v.bodyObjectId(body.debtorMemberId, "debtorMemberId"),
    creditor: v.bodyObjectId(body.creditorMemberId, "creditorMemberId"),
    amountMinor: body.amountMinor,
    currency: v.text(body.currency, "currency", { max: 3 }),
    note: body.note === undefined ? "" : v.text(body.note, "note", { min: 0, max: 300 }),
    confirmNow: readFlag(body.confirmNow, "confirmNow"),
  };
};

const readReversal = (body) => {
  v.requireBody(body, "body", ["amountMinor", "reason"], ["amountMinor", "reason"]);
  return { amountMinor: body.amountMinor, reason: v.text(body.reason, "reason", { min: 3, max: 300 }) };
};

/* ------------------------------------------------------------------ */
/* Rules                                                               */
/* ------------------------------------------------------------------ */

const memberOf = (group, id) => group.members.find((m) => String(m._id) === String(id)) || null;

/** Both parties exist and are active, non-anonymized members (FR-5.1, SL-12). */
const activeParty = (group, id) => {
  const member = memberOf(group, id);
  if (!member) throw new SplitError(422, "MEMBER_NOT_IN_GROUP", "That person isn't a member of this group.", { memberId: String(id) });
  if (member.status !== "active" || member.anonymized) throw new SplitError(422, "MEMBER_INACTIVE", "That person is no longer an active member of this group.", { memberId: String(id) });
  return member;
};

const currencyMatches = (group, currency) => {
  if (currency !== group.currency) throw new SplitError(422, "CURRENCY_MISMATCH", "The currency must match the group's currency.");
};

/** ADR-025: what the payer can pay the receiver without either crossing zero, from `balanceOf`. */
const outstanding = (balanceOf, payer, receiver) => {
  const debt = BigInt(Math.max(0, -balanceOf(payer)));
  const credit = BigInt(Math.max(0, balanceOf(receiver)));
  return debt < credit ? debt : credit;
};
const cachedBalance = (group) => (id) => {
  const m = memberOf(group, id);
  const value = m ? m.balanceMinor || 0 : 0;
  if (!Number.isSafeInteger(value)) throw ledger.ledgerInvariant("Cached balance is not a safe integer.");
  return value;
};

const limitError = (kind) => {
  if (kind === "payment") return new SplitError(409, "OVERPAYMENT_CONFIRMATION_REQUIRED", "This is more than is owed. Confirm that you want to record an overpayment.");
  if (kind === "waiver") return new SplitError(409, "WAIVER_EXCEEDS_DEBT", "A waiver can't be more than what is owed.");
  return new SplitError(409, "REVERSAL_EXCEEDS_SETTLEMENT", "That is more than what is left to reverse of this settlement.");
};

/** Σ confirmed reversals of an original settlement (read in the session). */
const reversedSoFar = async (session, original) => {
  const rows = await SplitSettlement.find({ reverses: original._id, kind: "reversal", status: "confirmed" }, { amountMinor: 1 }, { session }).lean();
  return rows.reduce((total, r) => total + BigInt(r.amountMinor), 0n);
};

/** Who may cancel (§7.3): payment recorder or ledger payer · waiver recorder · reversal requester. */
const mayCancel = (s, memberId) => {
  const id = String(memberId);
  if (s.kind === "payment") return id === String(s.recordedByMember) || id === String(s.payer);
  if (s.kind === "waiver") return id === String(s.recordedByMember);
  return id === String(s.requestedBy);
};
const cancelCapacity = (s, memberId) => {
  const id = String(memberId);
  if (s.kind === "reversal") return "requester";
  if (id === String(s.recordedByMember)) return "recorder";
  return "payer";
};

const involved = (s) => [...new Set([s.payer, s.receiver, s.confirmerMember, s.recordedByMember, s.requestedBy].filter(Boolean).map(String))].map(oid);

const writeTransition = (session, s, { from, to, actor, user, capacity, reason = null, ledgerEntry = null }) =>
  SplitSettlementTransition.create(
    [{ settlement: s._id, group: s.group, from, to, actorUser: user.id, actorMember: actor._id, actorCapacity: capacity, reason, ledgerEntry }],
    { session }
  );

const writeActivity = (session, group, s, { action, actor, user }) =>
  activity.record(session, {
    group: group._id,
    actorUser: user.id,
    actorMember: actor._id,
    action,
    target: { type: "settlement", id: s._id, version: null },
    summary: { description: s.kind, amountMinor: s.amountMinor },
    involvedMembers: involved(s),
    sequenceAfter: group.ledgerSeq,
  });

/* ------------------------------------------------------------------ */
/* Confirmation (inside a transaction whose gate reserved 1 entry)     */
/* ------------------------------------------------------------------ */

const confirmInSession = async (session, group, settlement, { actor, user, allowOverpayment }) => {
  if (String(settlement.confirmerMember) !== String(actor._id)) throw new SplitError(403, "NOT_CONFIRMER", "Only the person who received the money (or the creditor) can confirm this.");
  activeParty(group, settlement.payer);
  activeParty(group, settlement.receiver);

  let original = null;
  if (settlement.kind === "reversal") {
    original = await SplitSettlement.findOne({ _id: settlement.reverses, group: group._id }, null, { session }).lean();
    if (!original || original.status !== "confirmed" || !original.ledgerEntry) throw ledger.ledgerInvariant("The reversed settlement is not confirmed.");
    const left = BigInt(original.amountMinor) - (await reversedSoFar(session, original));
    if (BigInt(settlement.amountMinor) > left) throw limitError("reversal");
  }

  // post the entry first: ledger.append verifies the two members' cached balances (check C)
  const entryId = new mongoose.Types.ObjectId();
  const built = { _id: entryId, ...ledger.settlementEntry({ settlement, reversesEntry: original ? original.ledgerEntry : null }) };
  const [doc] = await ledger.append(session, group, [built], user.id);

  // SL-6: limits against the verified balances BEFORE this entry (= after − delta)
  if (settlement.kind !== "reversal") {
    const fresh = await SplitGroup.findById(group._id, { members: 1 }, { session }).lean();
    const after = cachedBalance(fresh);
    const x = settlement.amountMinor;
    const before = (id) => after(id) - (String(id) === String(settlement.payer) ? x : String(id) === String(settlement.receiver) ? -x : 0);
    const owed = outstanding(before, settlement.payer, settlement.receiver);
    if (BigInt(x) > owed && !(settlement.kind === "payment" && allowOverpayment)) throw limitError(settlement.kind);
  }

  const at = new Date();
  const updated = await SplitSettlement.findOneAndUpdate(
    { _id: settlement._id, status: "pending", confirmerMember: actor._id },
    { $set: { status: "confirmed", statusChangedAt: at, ledgerEntry: doc._id } },
    { session, returnDocument: "after" }
  );
  if (!updated) throw state((await SplitSettlement.findById(settlement._id, { status: 1 }, { session }).lean() || {}).status || null);
  await writeTransition(session, updated, { from: "pending", to: "confirmed", actor, user, capacity: "confirmer", ledgerEntry: doc._id });
  await writeActivity(session, group, updated, { action: "settlement_confirmed", actor, user });
  return updated;
};

/* ------------------------------------------------------------------ */
/* Writes                                                              */
/* ------------------------------------------------------------------ */

/** Locks the group when a ledger invariant failed (financial rules §11.7), as expense writes do. */
const withLedgerLock = async (groupId, run) => {
  try {
    return await run();
  } catch (error) {
    if (error && error.cacheDrift) throw lockedError(await lockService.lockForFailure(groupId, "cache_drift"));
    if (error && error.integrityLock) throw lockedError(await lockService.lockForFailure(groupId, error.integrityLock));
    if (error && error.ledgerInvariant) await lockService.lockForFailure(groupId, "ledger_invariant");
    throw error;
  }
};

const create = async (session, group, fields, { actor, user, idempotency }) => {
  const [s] = await SplitSettlement.create(
    [{ _id: idempotency.resourceId, group: group._id, currency: group.currency, status: "pending", statusChangedAt: new Date(), recordedBy: user.id, recordedByMember: actor._id, idempotencyKey: idempotency.rawKey, ...fields }],
    { session }
  );
  await writeTransition(session, s, { from: null, to: "pending", actor, user, capacity: fields.kind === "reversal" ? "requester" : "recorder" });
  await writeActivity(session, group, s, { action: "settlement_recorded", actor, user });
  // automatic reminders 3, 7 and 30 days later: they only notify while still pending (SL-7)
  await outbox.enqueueReminders(session, s);
  return s;
};

const userOf = (member) => (member && member.user && !member.anonymized ? member.user : null);

/** POST /groups/:groupId/settlements — a payment (§3.7). */
const recordPayment = async (user, groupId, body, idempotency) => {
  const input = readPayment(body);
  const outcome = await withLedgerLock(groupId, () =>
    runFinanceTransaction({ idempotency }, async (session) => {
      const group = await gate(groupId, session, { financial: true, ledgerEntries: input.confirmNow ? 1 : 0 });
      const actor = groups.actorIn(group, user.id);
      currencyMatches(group, input.currency);
      readAmount(input.amountMinor, group.currency);
      if (String(input.from) === String(input.to)) throw new SplitError(422, "SAME_MEMBER", "The payer and the receiver must be different people.");
      const payer = activeParty(group, input.from);
      const receiver = activeParty(group, input.to);
      if (input.confirmNow && String(actor._id) !== String(receiver._id)) throw new SplitError(403, "NOT_CONFIRMER", "Only the person who received the money can confirm it now.");
      if (BigInt(input.amountMinor) > outstanding(cachedBalance(group), payer._id, receiver._id) && !input.allowOverpayment) throw limitError("payment");
      const s = await create(session, group, {
        kind: "payment",
        payer: payer._id,
        payerUser: userOf(payer),
        receiver: receiver._id,
        receiverUser: userOf(receiver),
        confirmerMember: receiver._id,
        confirmerUser: userOf(receiver),
        amountMinor: input.amountMinor,
        method: input.method,
        reference: input.reference,
        note: input.note,
        settledOn: input.settledOn,
        allowOverpayment: input.allowOverpayment,
      }, { actor, user, idempotency });
      if (input.confirmNow) await confirmInSession(session, group, s, { actor, user, allowOverpayment: input.allowOverpayment });
      return { ref: { id: s._id, v: 1, s: 201 } };
    })
  );
  return written(user, groupId, outcome, idempotency.resourceId);
};

/** POST /groups/:groupId/waivers (§3.7, F4). */
const recordWaiver = async (user, groupId, body, idempotency) => {
  const input = readWaiver(body);
  const outcome = await withLedgerLock(groupId, () =>
    runFinanceTransaction({ idempotency }, async (session) => {
      const group = await gate(groupId, session, { financial: true, ledgerEntries: input.confirmNow ? 1 : 0 });
      const actor = groups.actorIn(group, user.id);
      currencyMatches(group, input.currency);
      readAmount(input.amountMinor, group.currency);
      if (String(input.debtor) === String(input.creditor)) throw new SplitError(422, "SAME_MEMBER", "The debtor and the creditor must be different people.");
      const debtor = activeParty(group, input.debtor);
      const creditor = activeParty(group, input.creditor);
      const isCreditor = String(actor._id) === String(creditor._id);
      if (!isCreditor && String(actor._id) !== String(debtor._id)) throw new SplitError(403, "NOT_SETTLEMENT_PARTY", "Only the two people involved can record or request a waiver.");
      if (input.confirmNow && !isCreditor) throw new SplitError(403, "NOT_CONFIRMER", "Only the creditor can forgive a debt directly.");
      if (BigInt(input.amountMinor) > outstanding(cachedBalance(group), debtor._id, creditor._id)) throw limitError("waiver");
      const s = await create(session, group, {
        kind: "waiver",
        payer: debtor._id,
        payerUser: userOf(debtor),
        receiver: creditor._id,
        receiverUser: userOf(creditor),
        confirmerMember: creditor._id,
        confirmerUser: userOf(creditor),
        amountMinor: input.amountMinor,
        method: "other",
        note: input.note,
        settledOn: new Date().toISOString().slice(0, 10),
      }, { actor, user, idempotency });
      if (input.confirmNow) await confirmInSession(session, group, s, { actor, user, allowOverpayment: false });
      return { ref: { id: s._id, v: 1, s: 201 } };
    })
  );
  return written(user, groupId, outcome, idempotency.resourceId);
};

/** POST …/settlements/:id/reversal (§3.8, C10). Creates a NEW pending reversal settlement. */
const requestReversal = async (user, groupId, originalId, body, idempotency) => {
  const input = readReversal(body);
  const outcome = await withLedgerLock(groupId, () =>
    runFinanceTransaction({ idempotency }, async (session) => {
      const group = await gate(groupId, session, { financial: true });
      const actor = groups.actorIn(group, user.id);
      readAmount(input.amountMinor, group.currency);
      const original = await SplitSettlement.findOne({ _id: originalId, group: group._id }, null, { session }).lean();
      if (!original || !visibleTo(original, { level: "active", member: actor })) throw notFound();
      if (original.kind === "reversal") throw new SplitError(409, "SETTLEMENT_STATE", "A reversal can't be reversed. Record a new payment instead.", { currentStatus: original.status });
      if (original.status !== "confirmed") throw state(original.status);
      const P = String(original.payer);
      const R = String(original.receiver);
      const me = String(actor._id);
      if (me !== P && me !== R) throw new SplitError(403, "NOT_SETTLEMENT_PARTY", "Only the two people involved can ask to reverse this.");
      activeParty(group, P);
      activeParty(group, R);
      if (await SplitSettlement.exists({ reverses: original._id, kind: "reversal", status: "pending" }).session(session)) {
        throw new SplitError(409, "REVERSAL_ALREADY_PENDING", "A reversal of this settlement is already waiting for confirmation.");
      }
      const left = BigInt(original.amountMinor) - (await reversedSoFar(session, original));
      if (BigInt(input.amountMinor) > left) throw limitError("reversal");
      const counterparty = me === P ? R : P;
      const payerMember = memberOf(group, R);
      const receiverMember = memberOf(group, P);
      const confirmer = memberOf(group, counterparty);
      const s = await create(session, group, {
        kind: "reversal",
        reverses: original._id,
        requestedBy: actor._id,
        payer: payerMember._id,
        payerUser: userOf(payerMember),
        receiver: receiverMember._id,
        receiverUser: userOf(receiverMember),
        confirmerMember: confirmer._id,
        confirmerUser: userOf(confirmer),
        amountMinor: input.amountMinor,
        method: "other",
        note: input.reason,
        settledOn: new Date().toISOString().slice(0, 10),
      }, { actor, user, idempotency });
      return { ref: { id: s._id, v: 1, s: 201 } };
    })
  );
  return written(user, groupId, outcome, idempotency.resourceId);
};

/** POST …/settlements/:id/confirm (§3.8). */
const confirm = async (user, groupId, settlementId, body, idempotency) => {
  v.requireBody(body || {}, "body", ["allowOverpayment"]);
  const allowOverpayment = readFlag((body || {}).allowOverpayment, "allowOverpayment");
  const outcome = await withLedgerLock(groupId, () =>
    runFinanceTransaction({ idempotency }, async (session) => {
      const group = await gate(groupId, session, { financial: true, ledgerEntries: 1 });
      const actor = groups.actorIn(group, user.id);
      const s = await SplitSettlement.findOne({ _id: settlementId, group: group._id }, null, { session }).lean();
      if (!s || !visibleTo(s, { level: "active", member: actor })) throw notFound();
      if (String(s.confirmerMember) !== String(actor._id)) throw new SplitError(403, "NOT_CONFIRMER", "Only the person who received the money (or the creditor) can confirm this.");
      if (s.status !== "pending") throw state(s.status);
      await confirmInSession(session, group, s, { actor, user, allowOverpayment });
      return { ref: { id: s._id, v: 2, s: 200 } };
    })
  );
  return written(user, groupId, outcome, settlementId);
};

/** Reject (confirmer) or cancel (documented canceller) — no ledger effect (§11.6.1). */
const resolve = (to) => async (user, groupId, settlementId, body, idempotency) => {
  const reason = readReason(body || {});
  const outcome = await withLedgerLock(groupId, () =>
    runFinanceTransaction({ idempotency }, async (session) => {
      const group = await gate(groupId, session, { financial: true });
      const actor = groups.actorIn(group, user.id);
      const s = await SplitSettlement.findOne({ _id: settlementId, group: group._id }, null, { session }).lean();
      if (!s || !visibleTo(s, { level: "active", member: actor })) throw notFound();
      let capacity;
      if (to === "rejected") {
        if (String(s.confirmerMember) !== String(actor._id)) throw new SplitError(403, "NOT_CONFIRMER", "Only the person who would confirm this can reject it.");
        capacity = "confirmer";
      } else {
        if (!mayCancel(s, actor._id)) throw new SplitError(403, "NOT_AUTHORIZED_CANCELLER", "Only the person who recorded or requested this can cancel it.");
        capacity = cancelCapacity(s, actor._id);
      }
      if (s.status !== "pending") throw state(s.status);
      const updated = await SplitSettlement.findOneAndUpdate(
        { _id: s._id, status: "pending" },
        { $set: { status: to, statusChangedAt: new Date() } },
        { session, returnDocument: "after" }
      );
      if (!updated) throw state((await SplitSettlement.findById(s._id, { status: 1 }, { session }).lean() || {}).status || null);
      await writeTransition(session, updated, { from: "pending", to, actor, user, capacity, reason });
      await writeActivity(session, group, updated, { action: to === "rejected" ? "settlement_rejected" : "settlement_cancelled", actor, user });
      return { ref: { id: s._id, v: 2, s: 200 } };
    })
  );
  return written(user, groupId, outcome, settlementId);
};

/**
 * POST …/settlements/:id/remind (backend architecture §6.5). The rate
 * limits are part of the update filter, so concurrent reminders can't
 * exceed them. No ledger effect, but it uses the financial gate: while the
 * group is locked the confirmer couldn't act, so reminding is refused (423).
 */
const REMIND_LIMIT = 10;
const REMIND_GAP_MS = 24 * 60 * 60 * 1000;
const remind = async (user, groupId, settlementId, idempotency) => {
  const outcome = await runFinanceTransaction({ idempotency }, async (session) => {
    const group = await gate(groupId, session, { financial: true });
    const actor = groups.actorIn(group, user.id);
    const s = await SplitSettlement.findOne({ _id: settlementId, group: group._id }, null, { session }).lean();
    if (!s) throw notFound();
    const me = String(actor._id);
    const allowed = [s.recordedByMember, s.kind === "payment" ? s.payer : null, s.requestedBy].some((id) => id && String(id) === me);
    if (!allowed) throw new SplitError(403, "NOT_AUTHORIZED_REMINDER", "Only the person who recorded, paid or requested this can send a reminder.");
    if (s.status !== "pending") throw state(s.status);
    const confirmer = group.members.id(s.confirmerMember);
    if (!userOf(confirmer)) throw new SplitError(409, "CONFIRMER_NOT_REGISTERED", "They need to join Daily Routine before they can be reminded. Share an invite instead.");
    const now = new Date();
    const updated = await SplitSettlement.findOneAndUpdate(
      {
        _id: s._id,
        status: "pending",
        $and: [
          { $or: [{ "reminders.count": { $exists: false } }, { "reminders.count": { $lt: REMIND_LIMIT } }] },
          { $or: [{ "reminders.lastSentAt": null }, { "reminders.lastSentAt": { $exists: false } }, { "reminders.lastSentAt": { $lte: new Date(now.getTime() - REMIND_GAP_MS) } }] },
        ],
      },
      { $inc: { "reminders.count": 1 }, $set: { "reminders.lastSentAt": now } },
      { session, returnDocument: "after" }
    );
    if (!updated) {
      const count = (s.reminders && s.reminders.count) || 0;
      if (count >= REMIND_LIMIT) throw new SplitError(429, "REMINDER_LIMIT_REACHED", "No more reminders can be sent for this one.");
      const next = new Date(new Date(s.reminders.lastSentAt).getTime() + REMIND_GAP_MS).toISOString();
      throw new SplitError(429, "REMINDER_TOO_SOON", "A reminder was already sent today.", { nextAllowedAt: next });
    }
    await writeActivity(session, group, updated, { action: "settlement_reminded", actor, user });
    return { ref: { id: s._id, v: 1, s: 200 } };
  });
  return written(user, groupId, outcome, settlementId);
};

/* ------------------------------------------------------------------ */
/* Views and reads                                                     */
/* ------------------------------------------------------------------ */

/** Former members see only settlements where they took part (§3.10). */
function visibleTo(s, resolved) {
  if (resolved.level === "active") return true;
  const me = String(resolved.member._id);
  return [s.payer, s.receiver, s.confirmerMember, s.recordedByMember, s.requestedBy].some((id) => id && String(id) === me);
}

const presentSettlement = (s, group, resolved, { hidden }) => {
  const me = String(resolved.member._id);
  const active = resolved.level === "active" && group.status === "active" && !hidden;
  const pending = s.status === "pending";
  const confirmer = memberOf(group, s.confirmerMember);
  return {
    id: String(s._id),
    groupId: String(s.group),
    kind: s.kind,
    status: s.status,
    fromMemberId: String(s.payer),
    toMemberId: String(s.receiver),
    amountMinor: hidden ? null : s.amountMinor,
    currency: s.currency,
    method: s.method,
    reference: s.reference,
    note: s.note,
    settledOn: s.settledOn,
    confirmerMemberId: String(s.confirmerMember),
    confirmerCanConfirm: Boolean(confirmer && confirmer.user && !confirmer.anonymized),
    requestedByMemberId: s.requestedBy ? String(s.requestedBy) : null,
    recordedByMemberId: String(s.recordedByMember),
    reversesId: s.reverses ? String(s.reverses) : null,
    allowOverpayment: Boolean(s.allowOverpayment),
    createdAt: s.createdAt ? new Date(s.createdAt).toISOString() : null,
    statusChangedAt: s.statusChangedAt ? new Date(s.statusChangedAt).toISOString() : null,
    financialsHidden: hidden,
    permissions: {
      canConfirm: active && pending && String(s.confirmerMember) === me,
      canReject: active && pending && String(s.confirmerMember) === me,
      canCancel: active && pending && mayCancel(s, me),
      canRequestReversal: active && s.status === "confirmed" && s.kind !== "reversal" && (String(s.payer) === me || String(s.receiver) === me),
      canRemind:
        active && pending && Boolean(confirmer && confirmer.user && !confirmer.anonymized) &&
        [s.recordedByMember, s.kind === "payment" ? s.payer : null, s.requestedBy].some((id) => id && String(id) === me),
    },
    reminders: { count: (s.reminders && s.reminders.count) || 0, lastSentAt: s.reminders && s.reminders.lastSentAt ? new Date(s.reminders.lastSentAt).toISOString() : null },
  };
};

const loadRead = async (req) => {
  const group = await SplitGroup.findById(req.split.groupId).lean();
  const resolved = access.resolveAccess(group, req.user.id);
  if (!resolved) throw new SplitError(404, "NOT_FOUND", "Group not found.");
  const hidden = await isHidden(group);
  return { group, resolved, hidden };
};

/** Hidden while locked or while the group's balances can't be verified (FL-7). */
const isHidden = async (group) => {
  if (lockService.isLocked(group)) return true;
  const result = await balances.verifiedBalances(group);
  return result.status !== balances.VERIFIED;
};

const written = async (user, groupId, outcome, id) => {
  const settlementId = outcome.replayed ? outcome.record.r.id : id;
  return { replayed: Boolean(outcome.replayed), ...(await resultFor(user, groupId, settlementId)) };
};

/** Write/replay response: the settlement + verified balances (P4); redacted when hidden. */
const resultFor = async (user, groupId, settlementId) => {
  const [s, group] = await Promise.all([SplitSettlement.findOne({ _id: settlementId, group: groupId }).lean(), SplitGroup.findById(groupId).lean()]);
  const resolved = access.resolveAccess(group, user.id);
  if (!s || !resolved || !visibleTo(s, resolved)) throw notFound();
  const { result, block } = await balances.expenseBalancesBlock(group, resolved);
  const hidden = result.status !== balances.VERIFIED;
  return { settlement: presentSettlement(s, group, resolved, { hidden }), balances: block };
};

const encodeCursor = (s) => Buffer.from(`${new Date(s.createdAt).toISOString()}|${s._id}`).toString("base64url");
const decodeCursor = (cursor) => {
  const text = typeof cursor === "string" && cursor.length <= 80 ? Buffer.from(cursor, "base64url").toString("utf8") : "";
  const match = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\|([a-f0-9]{24})$/.exec(text);
  if (!match) throw validationError("cursor", "Invalid cursor.");
  return { at: new Date(match[1]), id: oid(match[2]) };
};

/** GET /groups/:groupId/settlements?status=pending|all&cursor= */
const list = async (req) => {
  const { group, resolved, hidden } = await loadRead(req);
  const status = req.query.status === undefined ? "all" : v.oneOf(req.query.status, "status", ["all", "pending", "confirmed", "rejected", "cancelled"]);
  const filter = { group: group._id };
  if (status !== "all") filter.status = status;
  if (resolved.level !== "active") {
    const me = resolved.member._id;
    filter.$or = [{ payer: me }, { receiver: me }, { confirmerMember: me }, { recordedByMember: me }, { requestedBy: me }];
  }
  if (req.query.cursor !== undefined) {
    const c = decodeCursor(req.query.cursor);
    filter.$and = [{ $or: [{ createdAt: { $lt: c.at } }, { createdAt: c.at, _id: { $lt: c.id } }] }];
  }
  const rows = await SplitSettlement.find(filter).sort({ createdAt: -1, _id: -1 }).limit(21).lean();
  const page = rows.slice(0, 20);
  return {
    items: page.map((s) => presentSettlement(s, group, resolved, { hidden })),
    nextCursor: rows.length > 20 ? encodeCursor(page[page.length - 1]) : null,
    financialsHidden: hidden,
  };
};

const loadOne = async (req, settlementIdText) => {
  const settlementId = v.objectId(settlementIdText, "Settlement");
  const ctx = await loadRead(req);
  const s = await SplitSettlement.findOne({ _id: settlementId, group: ctx.group._id }).lean();
  if (!s || !visibleTo(s, ctx.resolved)) throw notFound();
  return { ...ctx, s };
};

/** GET /groups/:groupId/settlements/:settlementId */
const getOne = async (req, settlementIdText) => {
  const { group, resolved, hidden, s } = await loadOne(req, settlementIdText);
  const view = presentSettlement(s, group, resolved, { hidden });
  // what a "Report a mistake" request may still undo (confirmed payments/waivers only)
  if (s.status === "confirmed" && s.kind !== "reversal") {
    const reversed = await SplitSettlement.find({ group: group._id, reverses: s._id, kind: "reversal", status: "confirmed" }, { amountMinor: 1 }).lean();
    const pendingReversal = await SplitSettlement.exists({ group: group._id, reverses: s._id, kind: "reversal", status: "pending" });
    view.reversibleMinor = hidden ? null : s.amountMinor - reversed.reduce((sum, r) => sum + r.amountMinor, 0);
    view.reversalPending = Boolean(pendingReversal);
  }
  return view;
};

/** GET …/settlements/:id/transitions (§3.9). Ledger sequences only while figures are visible. */
const transitions = async (req, settlementIdText) => {
  const { s, hidden } = await loadOne(req, settlementIdText);
  const rows = await SplitSettlementTransition.find({ settlement: s._id }).sort({ createdAt: 1, _id: 1 }).lean();
  const entries = hidden ? new Map() : new Map((await mongoose.connection.collection("split_ledger_entries").find({ _id: { $in: rows.map((r) => r.ledgerEntry).filter(Boolean) } }, { projection: { sequence: 1 } }).toArray()).map((e) => [String(e._id), e.sequence]));
  return {
    data: rows.map((r) => ({
      from: r.from,
      to: r.to,
      actorMemberId: String(r.actorMember),
      capacity: r.actorCapacity,
      reason: r.reason,
      at: new Date(r.createdAt).toISOString(),
      ...(r.ledgerEntry ? { ledgerSequence: hidden ? null : entries.get(String(r.ledgerEntry)) || null } : {}),
    })),
    reminders: { count: (s.reminders && s.reminders.count) || 0, lastSentAt: s.reminders && s.reminders.lastSentAt ? new Date(s.reminders.lastSentAt).toISOString() : null },
  };
};

/** Pending settlements for the balances response (§3.6 `pendingSettlements`); empty unless verified. */
const pendingForBalances = async (group, resolved, verified) => {
  if (!verified) return [];
  const filter = { group: group._id, status: "pending" };
  if (resolved.level !== "active") {
    const me = resolved.member._id;
    filter.$or = [{ payer: me }, { receiver: me }, { confirmerMember: me }, { recordedByMember: me }, { requestedBy: me }];
  }
  const rows = await SplitSettlement.find(filter).sort({ createdAt: 1, _id: 1 }).limit(100).lean();
  return rows.map((s) => ({ id: String(s._id), kind: s.kind, fromMemberId: String(s.payer), toMemberId: String(s.receiver), amountMinor: s.amountMinor, confirmerMemberId: String(s.confirmerMember) }));
};

/**
 * GET /settlements/pending (API §2): across my groups, what waits for my
 * confirmation and what I recorded or requested that waits for someone
 * else. Amounts only for groups whose figures are visible.
 */
const pendingForUser = async (req) => {
  const { myMemberships, hiddenChecker } = require("./feed.service");
  const memberships = (await myMemberships(req.user.id)).filter((x) => x.resolved.level === "active");
  if (memberships.length === 0) return { awaitingMe: [], awaitingOthers: [] };
  const isHidden = hiddenChecker();
  const rows = await SplitSettlement.find({
    status: "pending",
    $or: memberships.map(({ group, resolved }) => ({ group: group._id, $or: [{ confirmerMember: resolved.member._id }, { recordedByMember: resolved.member._id }, { requestedBy: resolved.member._id }, { payer: resolved.member._id }, { receiver: resolved.member._id }] })),
  })
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();
  const byGroup = new Map(memberships.map((x) => [String(x.group._id), x]));
  const awaitingMe = [];
  const awaitingOthers = [];
  for (const s of rows) {
    const { group, resolved } = byGroup.get(String(s.group));
    const view = { ...presentSettlement(s, group, resolved, { hidden: await isHidden(group) }), groupName: group.name };
    (String(s.confirmerMember) === String(resolved.member._id) ? awaitingMe : awaitingOthers).push(view);
  }
  return { awaitingMe, awaitingOthers };
};

module.exports = {
  remind,
  pendingForUser,
  recordPayment,
  recordWaiver,
  requestReversal,
  confirm,
  reject: resolve("rejected"),
  cancel: resolve("cancelled"),
  list,
  getOne,
  transitions,
  resultFor,
  pendingForBalances,
  outstanding,
  presentSettlement,
};
