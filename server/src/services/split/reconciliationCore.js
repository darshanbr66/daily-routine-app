const engine = require("./engine");
const { hashValue, createDigest, CONTEXTS } = require("./canonical");
const checkpointRules = require("./checkpoint");

/**
 * Reconciliation — the PURE core (phase-4 plan §4.1–§4.4; financial rules
 * §11.2–11.3). No database access, no clock, no randomness: the same input
 * always gives the same report and reportHash. The snapshot loader
 * (reconciliation.service.js) feeds it; the recovery tooling (Step 4.6)
 * will use it to predict post-recovery outcomes.
 *
 * Four independent views, compared per member:
 *   L  ledger     Σ postings of every entry, from sequence 1   — the truth
 *   K  cache      group.members[].balanceMinor                  — must = L
 *   D  documents  engine.computeExpense over each ACTIVE expense's stored
 *                 input (per source document must = L of that source)
 *   E  edges      Σ incoming − Σ outgoing edges                 — must = L
 *
 * Checks (severity: critical unless noted):
 *   R01 sequences exactly 1..ledgerSeq (gaps, duplicates, beyond ledgerSeq)
 *   R02 entry shape (safe non-zero postings, no member twice, members of
 *       the group, currency, kind/source/reverses combination, edge shape)
 *   R03 Σ postings = 0 per entry                       R04 edges ⇔ postings
 *   R05 reversals: same group/source, exact negation, ≤ 1 per target, never
 *       of a reversal, target earlier in the ledger
 *   R06 active expense: exactly one un-reversed entry at its version,
 *       currentLedgerEntry points to it
 *   R07 deleted expense: no un-reversed entry, no currentLedgerEntry
 *   R08 D = L per source document; engine recompute = stored amount,
 *       payers and shares; live entry = postings/edges from the nets
 *   R09 no orphan sources; every correction listed by a recovery action
 *   R10 settlements (Phase 5): every settlement / waiver /
 *       settlement_reversal entry belongs to a CONFIRMED settlement of the
 *       group that names it as its ledgerEntry, exactly one entry per
 *       settlement, kind by settlement kind, postings payer +x / receiver
 *       −x, edge receiver → payer; a reversal's entry names the original's
 *       entry, the original is a confirmed payment or waiver between the
 *       same two members in the opposite direction, and Σ confirmed
 *       reversals ≤ the original amount; pending, rejected and cancelled
 *       settlements have no entry
 *   R11 Σ L = 0                                        R12 E = L
 *   R13 K = L per member                               (severity cache_drift)
 *   R14 former members' L = 0
 *   R15 expenseCount = active expenses                 (warning: never locks)
 *   R16 every checkpoint = the prefix of the ledger at its sequence
 *
 * Any non-warning finding fails the run. Lock reason: "cache_drift" only
 * when R13 is the ONLY failing check, otherwise "reconciliation_failed"
 * (P6). Amounts are BigInt throughout; nothing is divided or rounded.
 *
 * The report also binds the exact records examined (`inputs`: digests of
 * the group's financial fields, every ledger entry, every expense
 * document's financial fields, checkpoints and recovery actions — context
 * reconciliation-input/v1). Two reports are equal only if the same data
 * gave the same findings; `writeSeq` is the only field outside the
 * examined data (it is reported, but changes with non-financial writes and
 * with the lock itself).
 *
 * Expected shapes of the collections later steps create (validated here,
 * malformed data is a finding, never ignored):
 *   split_ledger_checkpoints (4.4) { group, sequence ≥ 1, entryCount = sequence,
 *       balances[{ member, balanceMinor }] (non-zero, sorted, unique),
 *       balancesHash, reportId, reportHash } — content and the link to its
 *       clean "checkpoint" report are checked with services/split/checkpoint.js
 *       (the loader passes the linked reports as `checkpointReports`); then
 *       its balances are compared with the ledger prefix recomputed from 1.
 *   split_recovery_actions (4.6) { _id, group, ledgerEntryIds[] } — a
 *       correction entry is accepted only when the action named by its
 *       source.id belongs to the group and lists the entry.
 */
const REPORT_VERSION = 2; // v2 (Phase 5): settlements checked by R10 and bound in inputs.settlements
const MAX_FINDINGS_PER_CODE = 25;
const SEVERITY = Object.freeze({
  R01: "critical",
  R02: "critical",
  R03: "critical",
  R04: "critical",
  R05: "critical",
  R06: "critical",
  R07: "critical",
  R08: "critical",
  R09: "critical",
  R10: "critical",
  R11: "critical",
  R12: "critical",
  R13: "cache_drift",
  R14: "critical",
  R15: "warning",
  R16: "critical",
});
const PHASE5_KINDS = new Set(["settlement", "waiver", "settlement_reversal"]);
const KNOWN_KINDS = new Set(["expense", "expense_reversal", "correction", ...PHASE5_KINDS]);
const OBJECT_ID = /^[a-f0-9]{24}$/;

const str = (value) => (value === null || value === undefined ? null : String(value));
const isId = (value) => typeof value === "string" && OBJECT_ID.test(value);
const add = (map, key, amount) => map.set(key, (map.get(key) || 0n) + amount);
/** BigInt → canonical value: a number when safe, else its decimal text. */
const out = (n) => (n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : `${n}`);
const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Any stored value → a canonical value that keeps its type: tagged ObjectIds,
 * dates, non-safe numbers and other BSON types, so a changed type is a
 * changed record. Used for the input digests only.
 */
const fingerprint = (value) => {
  if (value === null || value === undefined) return null;
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      return Number.isSafeInteger(value) && !Object.is(value, -0) ? value : { $num: Object.is(value, -0) ? "-0" : String(value) };
    case "bigint":
      return { $big: String(value) };
    case "object":
      break;
    default:
      return { $type: typeof value };
  }
  if (Array.isArray(value)) return Array.from(value, (item) => fingerprint(item));
  if (value instanceof Date) return { $date: Number.isNaN(value.getTime()) ? "invalid" : value.toISOString() };
  if (value._bsontype === "ObjectId" || value._bsontype === "ObjectID") return { $oid: value.toHexString() };
  if (Buffer.isBuffer(value)) return { $bin: value.toString("base64") };
  if (typeof value._bsontype === "string") return { [`$${value._bsontype}`]: String(value) };
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) out[key] = fingerprint(value[key]);
  }
  return out;
};
const pick = (doc, fields) => {
  const out = {};
  for (const field of fields) out[field] = fingerprint(doc ? doc[field] : null);
  return out;
};
const GROUP_FIELDS = ["_id", "status", "currency", "ledgerSeq", "expenseCount"];
const MEMBER_FIELDS = ["_id", "status", "balanceMinor"];
const ENTRY_FIELDS = ["_id", "group", "sequence", "kind", "source", "reverses", "postings", "edges", "currency"];
const EXPENSE_FIELDS = ["_id", "group", "status", "version", "currency", "amountMinor", "payers", "shares", "splitMethod", "splitInput", "currentLedgerEntry"];
const CHECKPOINT_FIELDS = ["_id", "group", "sequence", "entryCount", "balances", "balancesHash", "reportId", "reportHash"];
const ACTION_FIELDS = ["_id", "group", "ledgerEntryIds"];
const SETTLEMENT_FIELDS = ["_id", "group", "kind", "reverses", "payer", "receiver", "amountMinor", "currency", "status", "confirmerMember", "requestedBy", "ledgerEntry"];
const SETTLEMENT_ENTRY_KIND = Object.freeze({ payment: "settlement", waiver: "waiver", reversal: "settlement_reversal" });
const digestOf = (rows) => {
  const d = createDigest(CONTEXTS.reconciliationInput);
  for (const row of rows) d.add(row);
  return d.digest();
};

/** Postings/edges as comparable text (sorted, canonical numbers). */
const postingsKey = (rows) =>
  rows
    .map((p) => `${p.member}:${p.delta}`)
    .sort()
    .join(",");
const edgesKey = (rows) =>
  rows
    .map((e) => `${e.from}>${e.to}:${e.amount}`)
    .sort()
    .join(",");

/**
 * @param {object} input
 *   group            { _id, ledgerSeq, writeSeq, currency, expenseCount, members[{ _id, status, balanceMinor }] }
 *   expenses         stored expense documents of the group
 *   checkpoints      [{ sequence, entryCount, balances[{ member, balanceMinor }] }]
 *   recoveryActions  [{ _id, ledgerEntryIds[] }]
 */
const createReconciler = ({ group, expenses = [], checkpoints = [], checkpointReports = [], recoveryActions = [], settlements = [] }) => {
  const groupId = str(group._id);
  const S = Number.isSafeInteger(group.ledgerSeq) && group.ledgerSeq >= 0 ? group.ledgerSeq : null;

  const findings = new Map(); // code → { list, dropped }
  const flag = (code, ref, detail) => {
    if (!findings.has(code)) findings.set(code, { list: [], dropped: 0 });
    const slot = findings.get(code);
    if (slot.list.length < MAX_FINDINGS_PER_CODE) slot.list.push({ code, severity: SEVERITY[code], ref, detail });
    else slot.dropped += 1;
  };
  if (S === null) flag("R01", { group: groupId }, "ledgerSeq is not a safe integer ≥ 0");

  const members = new Map();
  for (const m of Array.isArray(group.members) ? group.members : []) {
    const id = str(m && m._id);
    if (!isId(id) || members.has(id)) flag("R02", { member: id }, "group member missing an id or listed twice");
    else members.set(id, m);
  }
  const expensesById = new Map(expenses.map((e) => [str(e._id), e]));
  const settlementsById = new Map(settlements.map((x) => [str(x && x._id), x]));
  const bySettlement = new Map(); // settlement id → [{ id, kind, version, reverses, postings, edges }]
  const actionEntries = new Map(); // recovery action id → Set(entry ids)
  for (const action of recoveryActions) {
    if (!action || str(action.group) !== groupId || !Array.isArray(action.ledgerEntryIds)) continue; // not usable: its corrections stay unlisted (R09)
    actionEntries.set(str(action._id), new Set(action.ledgerEntryIds.map(str)));
  }
  const ledgerDigest = createDigest(CONTEXTS.reconciliationInput);

  const L = new Map(); // member → BigInt
  const E = new Map();
  const seen = new Set(); // sequences
  const entriesById = new Map(); // id → { sequence, kind, source, postings, edges }
  const reversedBy = new Map(); // target id → count
  const bySource = new Map(); // expense id → { sums: Map, entries: [] }
  let count = 0;
  let lastSequence = 0;
  let unordered = false;

  // R16: validate every checkpoint's shape first; only well-formed ones are
  // compared with the ledger prefix while the entries stream in.
  const checkpointResults = [];
  const failCheckpoint = (sequence, problem) => {
    const at = Number.isSafeInteger(sequence) ? sequence : -1;
    checkpointResults.push({ sequence: at, ok: false });
    flag("R16", { checkpoint: at }, problem);
  };
  const pending = [];
  const checkpointSequences = new Set();
  const reportsById = new Map(checkpointReports.filter(Boolean).map((r) => [str(r._id), r]));
  for (const cp of checkpoints) {
    const sequence = cp && cp.sequence;
    const problems = [];
    if (Number.isSafeInteger(sequence) && checkpointSequences.has(sequence)) problems.push("two checkpoints at one sequence");
    const rules = checkpointRules.checkpointProblems(cp, cp ? reportsById.get(str(cp.reportId)) || null : null, groupId);
    problems.push(...rules);
    const balances = new Map();
    if (rules.length === 0) for (const row of cp.balances) balances.set(str(row.member), BigInt(row.balanceMinor));
    if (Number.isSafeInteger(sequence)) checkpointSequences.add(sequence);
    if (problems.length > 0) failCheckpoint(sequence, problems.slice(0, 3).join("; "));
    else if (S !== null && sequence > S) failCheckpoint(sequence, "checkpoint beyond ledgerSeq");
    else pending.push({ sequence, entryCount: cp.entryCount, balances });
  }
  pending.sort((a, b) => a.sequence - b.sequence);
  const verifyCheckpoint = (cp) => {
    const problems = [];
    if (count !== cp.entryCount) problems.push(`ledger has ${count} entries up to it`);
    for (const id of new Set([...cp.balances.keys(), ...L.keys()])) {
      if ((cp.balances.get(id) || 0n) !== (L.get(id) || 0n)) {
        problems.push(`member ${id} differs`);
        break;
      }
    }
    if (problems.length === 0) checkpointResults.push({ sequence: cp.sequence, ok: true });
    else failCheckpoint(cp.sequence, problems.join("; "));
  };

  /** Feed one stored ledger entry. Entries must come in sequence order. */
  const addEntry = (raw) => {
    if (finished) throw new Error("reconciliation: entry after finish()");
    const id = str(raw._id);
    const sequence = raw.sequence;
    const ref = { entry: id, sequence: Number.isSafeInteger(sequence) ? sequence : -1 };
    ledgerDigest.add(pick(raw, ENTRY_FIELDS));

    // R16: checkpoints at or before the previous entry are complete now
    if (Number.isSafeInteger(sequence)) {
      while (pending.length > 0 && pending[0].sequence < sequence) verifyCheckpoint(pending.shift());
    }

    // R01
    if (!Number.isSafeInteger(sequence) || sequence < 1) flag("R01", ref, "sequence is not an integer ≥ 1");
    else {
      if (seen.has(sequence)) flag("R01", ref, "duplicate sequence");
      if (S !== null && sequence > S) flag("R01", ref, "entry beyond ledgerSeq");
      if (sequence < lastSequence) unordered = true;
      seen.add(sequence);
      lastSequence = Math.max(lastSequence, sequence);
    }
    count += 1;

    // R02 shape
    if (str(raw.group) !== groupId) flag("R02", ref, "entry of another group");
    if (!KNOWN_KINDS.has(raw.kind)) flag("R02", ref, "unknown kind");
    if (raw.currency !== group.currency) flag("R02", ref, "currency differs from the group");
    const source = raw.source || {};
    const sourceType = source.type;
    const sourceId = str(source.id);
    if (!isId(sourceId) || !Number.isSafeInteger(source.version) || source.version < 1) flag("R02", ref, "malformed source");
    const reverses = str(raw.reverses);
    if (raw.kind === "expense" && (sourceType !== "expense" || reverses !== null)) flag("R02", ref, "expense entry needs an expense source and no reverses");
    if (raw.kind === "expense_reversal" && (sourceType !== "expense" || reverses === null)) flag("R02", ref, "reversal needs an expense source and reverses");
    if (raw.kind === "correction" && (sourceType !== "recovery" || reverses !== null)) flag("R02", ref, "correction needs a recovery source and no reverses");
    if (PHASE5_KINDS.has(raw.kind) && sourceType !== "settlement") flag("R02", ref, "settlement entry needs a settlement source");
    if (sourceType === "settlement" && !PHASE5_KINDS.has(raw.kind)) flag("R02", ref, "settlement source on a non-settlement entry");

    const postings = [];
    const postingMembers = new Set();
    let total = 0n;
    for (const p of Array.isArray(raw.postings) ? raw.postings : []) {
      const member = str(p && p.member);
      if (!isId(member) || !members.has(member)) flag("R02", { ...ref, member }, "posting to a non-member");
      if (postingMembers.has(member)) flag("R02", { ...ref, member }, "member posted twice");
      postingMembers.add(member);
      if (!Number.isSafeInteger(p && p.deltaMinor) || p.deltaMinor === 0) {
        flag("R02", { ...ref, member }, "posting is not a non-zero safe integer");
        continue;
      }
      const delta = BigInt(p.deltaMinor);
      total += delta;
      postings.push({ member, delta });
      add(L, member, delta);
    }
    if (!Array.isArray(raw.postings)) flag("R02", ref, "postings missing");
    // R03
    if (total !== 0n) flag("R03", ref, "postings do not add up to zero");

    // R04 edges
    const edges = [];
    const flow = new Map();
    for (const e of Array.isArray(raw.edges) ? raw.edges : []) {
      const from = str(e && e.from);
      const to = str(e && e.to);
      if (!isId(from) || !isId(to) || from === to) {
        flag("R04", ref, "malformed edge");
        continue;
      }
      if (!Number.isSafeInteger(e.amountMinor) || e.amountMinor <= 0) {
        flag("R04", ref, "edge amount is not a positive safe integer");
        continue;
      }
      if (!members.has(from) || !members.has(to)) flag("R02", ref, "edge to a non-member");
      const amount = BigInt(e.amountMinor);
      edges.push({ from, to, amount });
      add(flow, to, amount);
      add(flow, from, -amount);
      add(E, to, amount);
      add(E, from, -amount);
    }
    for (const member of new Set([...flow.keys(), ...postings.map((p) => p.member)])) {
      const posted = postings.filter((p) => p.member === member).reduce((acc, p) => acc + p.delta, 0n);
      if ((flow.get(member) || 0n) !== posted) {
        flag("R04", { ...ref, member }, "edges do not reproduce the postings");
        break;
      }
    }

    const compact = { sequence, kind: raw.kind, sourceType, sourceId, version: source.version, postings, edges };
    if (entriesById.has(id)) flag("R01", ref, "entry id appears twice");
    entriesById.set(id, compact);

    // R05 reversals
    if (raw.kind === "expense_reversal" && reverses !== null) {
      const target = entriesById.get(reverses);
      reversedBy.set(reverses, (reversedBy.get(reverses) || 0) + 1);
      if (!target || target === compact) flag("R05", ref, "reversal target missing or later in the ledger");
      else {
        if (target.kind === "expense_reversal") flag("R05", ref, "reversal of a reversal");
        else if (target.kind !== "expense") flag("R05", ref, "reversal of a non-expense entry");
        if (target.sourceId !== sourceId || target.sourceType !== sourceType || target.version !== source.version) flag("R05", ref, "reversal source differs from its target");
        const negated = target.postings.map((p) => ({ member: p.member, delta: -p.delta }));
        const swapped = target.edges.map((e) => ({ from: e.to, to: e.from, amount: e.amount }));
        if (postingsKey(negated) !== postingsKey(postings) || edgesKey(swapped) !== edgesKey(edges)) flag("R05", ref, "not an exact negation of its target");
      }
      if (reversedBy.get(reverses) > 1) flag("R05", ref, "target reversed more than once");
    }

    // per-source accumulation (R06–R09)
    if (sourceType === "expense" && isId(sourceId)) {
      if (!bySource.has(sourceId)) bySource.set(sourceId, { sums: new Map(), entries: [] });
      const slot = bySource.get(sourceId);
      for (const p of postings) add(slot.sums, p.member, p.delta);
      slot.entries.push({ id, kind: raw.kind, version: source.version, postings, edges });
      if (!expensesById.has(sourceId)) flag("R09", ref, "entry of an expense that doesn't exist in this group");
    } else if (raw.kind === "correction" && !(actionEntries.has(sourceId) && actionEntries.get(sourceId).has(id))) {
      flag("R09", ref, "correction not listed by its recovery action");
    } else if (sourceType === "settlement" && isId(sourceId)) {
      if (!bySettlement.has(sourceId)) bySettlement.set(sourceId, []);
      bySettlement.get(sourceId).push({ id, ref, kind: raw.kind, version: source.version, reverses, postings, edges });
    } else if (sourceType === "recovery" && raw.kind !== "correction") {
      flag("R02", ref, "recovery source on a non-correction entry");
    }
  };

  let finished = false;
  const finish = () => {
    if (finished) throw new Error("reconciliation: finish() called twice");
    finished = true;
    // remaining checkpoints (R16): at or after the last entry
    while (pending.length > 0) verifyCheckpoint(pending.shift());
    if (unordered) flag("R01", { group: groupId }, "entries were not in sequence order");

    // R01 gaps
    if (S !== null) {
      let missing = 0;
      let first = null;
      for (let s = 1; s <= S; s += 1) {
        if (!seen.has(s)) {
          missing += 1;
          if (first === null) first = s;
        }
      }
      if (missing > 0) flag("R01", { group: groupId, sequence: first }, `${missing} sequence number(s) missing`);
    }

    // documents (R06, R07, R08) and D
    const D = new Map();
    let activeCount = 0;
    for (const expense of [...expenses].sort((a, b) => byId(str(a._id), str(b._id)))) {
      const eid = str(expense._id);
      const ref = { expense: eid };
      const slot = bySource.get(eid) || { sums: new Map(), entries: [] };
      const live = slot.entries.filter((e) => e.kind === "expense" && !reversedBy.has(e.id));
      const active = expense.status === "active";
      if (str(expense.group) !== groupId) flag("R02", ref, "expense of another group");
      if (active) {
        activeCount += 1;
        if (live.length !== 1) flag("R06", ref, `${live.length} un-reversed entries (expected 1)`);
        else {
          if (live[0].version !== expense.version) flag("R06", ref, "live entry is not at the expense's version");
          if (str(expense.currentLedgerEntry) !== live[0].id) flag("R06", ref, "currentLedgerEntry doesn't point to the live entry");
        }
      } else if (expense.status === "deleted") {
        if (live.length !== 0) flag("R07", ref, `${live.length} un-reversed entries on a deleted expense`);
        if (expense.currentLedgerEntry) flag("R07", ref, "deleted expense still has a currentLedgerEntry");
      } else {
        flag("R02", ref, "unknown expense status");
      }

      // R08: recompute from the stored input
      let computed = null;
      try {
        computed = engine.computeExpense({
          amountMinor: expense.amountMinor,
          currency: expense.currency,
          payers: (expense.payers || []).map((p) => ({ memberId: str(p.member), paidMinor: p.paidMinor })),
          splitMethod: expense.splitMethod,
          splitInput: expense.splitInput,
        });
      } catch {
        flag("R08", ref, "stored input can't be recomputed");
      }
      const expected = new Map();
      if (computed) {
        if (computed.amountMinor !== expense.amountMinor || expense.currency !== group.currency) flag("R08", ref, "amount or currency differs");
        const sharesStored = postingsKey((expense.shares || []).map((s) => ({ member: str(s.member), delta: s.shareMinor })));
        const sharesComputed = postingsKey(computed.shares.filter((s) => s.shareMinor !== 0).map((s) => ({ member: s.memberId, delta: s.shareMinor })));
        if (sharesStored !== sharesComputed) flag("R08", ref, "stored shares differ from a recalculation");
        const payersStored = postingsKey((expense.payers || []).map((p) => ({ member: str(p.member), delta: p.paidMinor })));
        const payersComputed = postingsKey(computed.payers.map((p) => ({ member: p.memberId, delta: p.paidMinor })));
        if (payersStored !== payersComputed) flag("R08", ref, "stored payers differ from a recalculation");
        if (active) {
          for (const n of computed.nets) if (n.netMinor !== 0) add(expected, n.memberId, BigInt(n.netMinor));
          for (const [m, v] of expected) add(D, m, v);
          if (live.length === 1) {
            let built = null;
            try {
              built = engine.entryFromNets(computed.nets.map((n) => ({ memberId: n.memberId, netMinor: n.netMinor })));
            } catch {
              flag("R08", ref, "nets can't form a ledger entry");
            }
            if (built) {
              const wantPostings = postingsKey(built.postings.map((p) => ({ member: p.memberId, delta: BigInt(p.deltaMinor) })));
              const wantEdges = edgesKey(built.edges.map((e) => ({ from: e.from, to: e.to, amount: BigInt(e.amountMinor) })));
              if (wantPostings !== postingsKey(live[0].postings) || wantEdges !== edgesKey(live[0].edges)) flag("R08", ref, "live entry differs from the stored input");
            }
          }
        }
      }
      // D = L for this source document (deleted → every member 0)
      if (computed || !active) {
        for (const member of new Set([...expected.keys(), ...slot.sums.keys()])) {
          if ((expected.get(member) || 0n) !== (slot.sums.get(member) || 0n)) {
            flag("R08", { ...ref, member }, "ledger total of this expense differs from its document");
            break;
          }
        }
      }
    }

    // R10 settlements
    const confirmedReversed = new Map(); // original settlement id → BigInt Σ confirmed reversal amounts
    for (const [sid, list] of [...bySettlement.entries()].sort(([a], [b]) => byId(a, b))) {
      const s = settlementsById.get(sid);
      for (const entry of list) {
        if (!s || str(s.group) !== groupId) {
          flag("R10", entry.ref, "entry of a settlement that doesn't exist in this group");
          continue;
        }
        if (s.status !== "confirmed") flag("R10", entry.ref, `entry of a ${s.status} settlement`);
        if (str(s.ledgerEntry) !== entry.id) flag("R10", entry.ref, "the settlement doesn't name this entry");
        if (SETTLEMENT_ENTRY_KIND[s.kind] !== entry.kind) flag("R10", entry.ref, "entry kind doesn't match the settlement kind");
        if (entry.version !== 1) flag("R10", entry.ref, "settlement entries have version 1");
        if (Number.isSafeInteger(s.amountMinor) && s.amountMinor > 0) {
          const x = BigInt(s.amountMinor);
          const want = postingsKey([
            { member: str(s.payer), delta: x },
            { member: str(s.receiver), delta: -x },
          ]);
          const wantEdges = edgesKey([{ from: str(s.receiver), to: str(s.payer), amount: x }]);
          if (postingsKey(entry.postings) !== want || edgesKey(entry.edges) !== wantEdges) flag("R10", entry.ref, "postings or edges differ from the settlement");
        }
        if (s.kind === "reversal") {
          const original = settlementsById.get(str(s.reverses));
          if (!original || str(original.group) !== groupId || original.status !== "confirmed" || !["payment", "waiver"].includes(original.kind)) flag("R10", entry.ref, "reversal of a settlement that isn't a confirmed payment or waiver of this group");
          else {
            if (entry.reverses !== str(original.ledgerEntry)) flag("R10", entry.ref, "reversal entry doesn't name the original's entry");
            if (str(original.payer) !== str(s.receiver) || str(original.receiver) !== str(s.payer)) flag("R10", entry.ref, "reversal isn't the opposite direction of the original");
          }
        } else if (entry.reverses !== null) flag("R10", entry.ref, "only a settlement reversal names an entry it reverses");
      }
      if (s && list.length > 1) flag("R10", { settlement: sid }, `${list.length} entries for one settlement (expected 1)`);
    }
    for (const s of [...settlements].sort((a, b) => byId(str(a && a._id), str(b && b._id)))) {
      const sid = str(s && s._id);
      const ref = { settlement: sid };
      if (!s || !isId(sid)) {
        flag("R10", ref, "settlement missing an id");
        continue;
      }
      if (str(s.group) !== groupId) flag("R02", ref, "settlement of another group");
      if (!Number.isSafeInteger(s.amountMinor) || s.amountMinor <= 0) flag("R10", ref, "amount is not a positive safe integer");
      if (s.currency !== group.currency) flag("R10", ref, "currency differs from the group");
      const posted = bySettlement.get(sid) || [];
      if (s.status === "confirmed") {
        if (posted.length === 0) flag("R10", ref, "confirmed settlement without its ledger entry");
      } else {
        if (posted.length > 0) flag("R10", ref, `${s.status} settlement has a ledger entry`);
        if (s.ledgerEntry) flag("R10", ref, `${s.status} settlement names a ledger entry`);
      }
      if (s.kind === "reversal" && s.status === "confirmed" && Number.isSafeInteger(s.amountMinor)) add(confirmedReversed, str(s.reverses), BigInt(s.amountMinor));
    }
    for (const [originalId, reversed] of [...confirmedReversed.entries()].sort(([a], [b]) => byId(a, b))) {
      const original = settlementsById.get(originalId);
      if (original && Number.isSafeInteger(original.amountMinor) && reversed > BigInt(original.amountMinor)) flag("R10", { settlement: originalId }, "confirmed reversals exceed the original amount");
    }

    // R11, R12, R13, R14
    let sumL = 0n;
    for (const v of L.values()) sumL += v;
    if (sumL !== 0n) flag("R11", { group: groupId }, "ledger balances don't add up to zero");
    for (const member of new Set([...L.keys(), ...E.keys()])) {
      if ((L.get(member) || 0n) !== (E.get(member) || 0n)) flag("R12", { member }, "edge flow differs from the ledger");
    }
    const K = new Map();
    for (const [id, m] of members) {
      if (!Number.isSafeInteger(m.balanceMinor)) {
        flag("R13", { member: id }, "cached balance is missing or not a safe integer");
        continue;
      }
      K.set(id, BigInt(m.balanceMinor));
      if ((L.get(id) || 0n) !== K.get(id)) flag("R13", { member: id }, "cached balance differs from the ledger");
      if (m.status !== "active" && (L.get(id) || 0n) !== 0n) flag("R14", { member: id }, "former member with a non-zero balance");
    }
    // R15 (warning only)
    if ((group.expenseCount || 0) !== activeCount) flag("R15", { group: groupId }, `expenseCount ${group.expenseCount || 0} ≠ ${activeCount} active`);

    // report
    const allFindings = [];
    for (const [code, slot] of [...findings.entries()].sort(([a], [b]) => byId(a, b))) {
      const list = slot.list.map((f) => ({ ...f, ref: Object.fromEntries(Object.entries(f.ref).filter(([, v]) => v !== null && v !== undefined)) }));
      list.sort((a, b) => byId(JSON.stringify([a.ref, a.detail]), JSON.stringify([b.ref, b.detail])));
      allFindings.push(...list);
      if (slot.dropped > 0) allFindings.push({ code, severity: SEVERITY[code], ref: {}, detail: `${slot.dropped} more finding(s) not listed` });
    }
    const failing = new Set(allFindings.filter((f) => f.severity !== "warning").map((f) => f.code));
    const clean = failing.size === 0;
    const lockReason = clean ? null : failing.size === 1 && failing.has("R13") ? "cache_drift" : "reconciliation_failed";

    const ids = [...new Set([...members.keys(), ...L.keys(), ...E.keys(), ...D.keys()])].filter((id) => id !== null).sort(byId);
    const vector = (map) => ids.map((member) => ({ member, minor: out(map.get(member) || 0n) }));
    const body = {
      v: REPORT_VERSION,
      type: "split-reconciliation-report",
      group: groupId,
      sequence: S === null ? -1 : S,
      writeSeq: Number.isSafeInteger(group.writeSeq) ? group.writeSeq : -1,
      entryCount: count,
      vectors: { L: vector(L), K: vector(K), D: vector(D), E: vector(E) },
      findings: allFindings,
      checkpoints: checkpointResults.sort((a, b) => a.sequence - b.sequence || (a.ok === b.ok ? 0 : a.ok ? -1 : 1)),
      inputs: {
        group: digestOf([{ ...pick(group, GROUP_FIELDS), members: (Array.isArray(group.members) ? group.members : []).map((m) => pick(m, MEMBER_FIELDS)) }]).hash,
        ledger: ledgerDigest.digest(),
        expenses: digestOf([...expenses].sort((a, b) => byId(str(a._id), str(b._id))).map((e) => pick(e, EXPENSE_FIELDS))),
        checkpoints: digestOf([...checkpoints].sort((a, b) => byId(str(a && a._id), str(b && b._id))).map((c) => pick(c, CHECKPOINT_FIELDS))),
        recoveryActions: digestOf([...recoveryActions].sort((a, b) => byId(str(a && a._id), str(b && b._id))).map((x) => pick(x, ACTION_FIELDS))),
        settlements: digestOf([...settlements].sort((a, b) => byId(str(a && a._id), str(b && b._id))).map((x) => pick(x, SETTLEMENT_FIELDS))),
      },
      result: clean ? "clean" : "failed",
      lockReason,
    };
    const { text, hash } = hashValue(CONTEXTS.reconciliationReport, body);
    return { clean, lockReason, findings: allFindings, report: body, reportText: text, reportHash: hash, sequence: body.sequence, writeSeq: body.writeSeq };
  };

  return { addEntry, finish };
};

/** The whole core over in-memory input (entries in any order). */
const reconcileModel = ({ group, entries = [], expenses = [], checkpoints = [], checkpointReports = [], recoveryActions = [], settlements = [] }) => {
  const reconciler = createReconciler({ group, expenses, checkpoints, checkpointReports, recoveryActions, settlements });
  const ordered = [...entries].sort((a, b) => (a.sequence || 0) - (b.sequence || 0) || byId(str(a._id), str(b._id)));
  for (const entry of ordered) reconciler.addEntry(entry);
  return reconciler.finish();
};

module.exports = { createReconciler, reconcileModel, SEVERITY, REPORT_VERSION, MAX_FINDINGS_PER_CODE, fingerprint };
