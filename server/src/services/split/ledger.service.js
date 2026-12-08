const mongoose = require("mongoose");

const SplitGroup = require("../../models/split/SplitGroup");
const SplitLedgerEntry = require("../../models/split/SplitLedgerEntry");
const { invariantError } = require("../../utils/split/SplitError");
const engine = require("./engine");

/**
 * The ONLY writer of ledger entries and of the members' cached
 * `balanceMinor` (financial rules §10, ADR-005). Always called inside
 * runFinanceTransaction, after the group gate has reserved the sequence
 * numbers (`ledgerEntries: n` → group.ledgerSeq is the LAST reserved one).
 *
 * Each entry is checked (N-1, N-2, safe integers) before insert; the
 * cache is updated with $inc in the same transaction and then checked to
 * still add up to zero. Any failure is an invariant error flagged
 * `ledgerInvariant`, so the caller locks the group after the abort.
 */
const oid = (id) => new mongoose.Types.ObjectId(String(id));

const ledgerInvariant = (message) => {
  const error = invariantError(message);
  error.ledgerInvariant = true;
  return error;
};

let failNextAppend = null;

/**
 * Test hook (NODE_ENV=test only): the next append fails AFTER inserting its
 * entries — "error" throws a plain error, "invariant" a ledger invariant
 * (which locks the group) — to prove the whole write rolls back.
 */
const failNextAppendForTest = (mode = "error") => {
  if (process.env.NODE_ENV !== "test") throw new Error("Test hook is only available in tests.");
  failNextAppend = mode;
};

const toDocPostings = (postings) => postings.map((p) => ({ member: oid(p.memberId), deltaMinor: p.deltaMinor }));
const toDocEdges = (edges) => edges.map((e) => ({ from: oid(e.from), to: oid(e.to), amountMinor: e.amountMinor }));
const fromDocPostings = (postings) => postings.map((p) => ({ memberId: String(p.member), deltaMinor: p.deltaMinor }));
const fromDocEdges = (edges) => edges.map((e) => ({ from: String(e.from), to: String(e.to), amountMinor: e.amountMinor }));

/**
 * Builds (does not insert) an `expense` entry from the engine's nets.
 */
const expenseEntry = ({ expenseId, version, nets }) => {
  let entry;
  try {
    entry = engine.entryFromNets(nets.map((row) => ({ memberId: row.memberId, netMinor: row.netMinor })));
  } catch (error) {
    throw ledgerInvariant(error.message);
  }
  return { kind: "expense", source: { type: "expense", id: oid(expenseId), version }, reverses: null, ...entry };
};

/** Builds the exact reversal of a stored entry. */
const reversalOf = (stored) => {
  let negated;
  try {
    negated = engine.negateEntry({ postings: fromDocPostings(stored.postings), edges: fromDocEdges(stored.edges) });
  } catch (error) {
    throw ledgerInvariant(`Stored entry ${stored._id} is inconsistent: ${error.message}`);
  }
  const kind = stored.kind === "expense" ? "expense_reversal" : null;
  if (!kind) throw ledgerInvariant(`Entries of kind ${stored.kind} can't be reversed here.`);
  return { kind, source: { ...stored.source }, reverses: stored._id, ...negated };
};

/**
 * Appends `entries` (built by expenseEntry / reversalOf) with the
 * sequence numbers reserved by the gate and applies the cache deltas.
 *
 * @param group  the group document returned by the gate (after $inc)
 * @returns the inserted entries (in order)
 */
const append = async (session, group, entries, actorUser) => {
  const last = group.ledgerSeq;
  const first = last - entries.length + 1;
  if (entries.length === 0 || first < 1) throw ledgerInvariant("Ledger sequence reservation mismatch.");

  const memberIds = new Set(group.members.map((m) => String(m._id)));
  const docs = entries.map((entry, index) => {
    for (const posting of entry.postings) {
      if (!memberIds.has(posting.memberId)) throw ledgerInvariant("A posting refers to a member outside the group.");
    }
    try {
      engine.assertEdgesMatchPostings(entry.postings, entry.edges);
    } catch (error) {
      throw ledgerInvariant(error.message);
    }
    return {
      _id: new mongoose.Types.ObjectId(),
      group: group._id,
      sequence: first + index,
      kind: entry.kind,
      source: entry.source,
      reverses: entry.reverses || null,
      postings: toDocPostings(entry.postings),
      edges: toDocEdges(entry.edges),
      currency: group.currency,
      actorUser: actorUser || null,
    };
  });
  await SplitLedgerEntry.insertMany(docs, { session, ordered: true });
  if (failNextAppend) {
    const mode = failNextAppend;
    failNextAppend = null;
    if (mode === "invariant") throw ledgerInvariant("Injected ledger invariant failure (test hook).");
    throw new Error("Injected ledger failure (test hook).");
  }

  // cache: one $inc per member with a non-zero total change
  const deltas = new Map();
  for (const entry of entries) {
    for (const posting of entry.postings) {
      deltas.set(posting.memberId, (deltas.get(posting.memberId) || 0n) + BigInt(posting.deltaMinor));
    }
  }
  const changes = [...deltas.entries()].filter(([, delta]) => delta !== 0n);
  if (changes.length > 0) {
    const inc = {};
    const arrayFilters = [];
    changes.forEach(([memberId, delta], index) => {
      const value = Number(delta);
      if (!Number.isSafeInteger(value)) throw ledgerInvariant("Balance change outside the safe integer range.");
      inc[`members.$[m${index}].balanceMinor`] = value;
      arrayFilters.push({ [`m${index}._id`]: oid(memberId) });
    });
    await SplitGroup.updateOne({ _id: group._id }, { $inc: inc }, { session, arrayFilters });
  }
  await assertCacheSumsToZero(session, group._id);
  return docs;
};

const assertCacheSumsToZero = async (session, groupId) => {
  const fresh = await SplitGroup.findById(groupId, { members: 1 }, { session }).lean();
  let total = 0n;
  for (const member of fresh.members) {
    if (!Number.isSafeInteger(member.balanceMinor)) throw ledgerInvariant("A cached balance is not a safe integer.");
    total += BigInt(member.balanceMinor);
  }
  if (total !== 0n) throw ledgerInvariant("Cached balances do not add up to zero.");
};

/** Ledger balances per member (strings), read in the session when given. */
const memberBalances = async (groupId, session = null) => {
  const rows = await SplitLedgerEntry.aggregate([
    { $match: { group: oid(groupId) } },
    { $unwind: "$postings" },
    { $group: { _id: "$postings.member", balance: { $sum: "$postings.deltaMinor" } } },
  ]).session(session);
  return new Map(
    rows.map((row) => {
      const value = Number(row.balance);
      if (!Number.isSafeInteger(value)) throw ledgerInvariant("Ledger balance outside the safe integer range.");
      return [String(row._id), value];
    })
  );
};

/** Response block: ledger-derived balances of active and former members. */
const balancesView = async (groupId) => {
  const group = await SplitGroup.findById(groupId, { members: 1, ledgerSeq: 1 }).lean();
  const ledger = await memberBalances(groupId);
  return {
    asOfSequence: group.ledgerSeq,
    source: "ledger",
    members: group.members.map((m) => ({ memberId: String(m._id), balanceMinor: ledger.get(String(m._id)) || 0 })),
  };
};

module.exports = { expenseEntry, reversalOf, append, memberBalances, balancesView, ledgerInvariant, failNextAppendForTest };
