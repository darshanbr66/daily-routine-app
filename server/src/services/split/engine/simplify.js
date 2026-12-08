/**
 * Pairwise balance breakdown and suggested payments
 * (financial rules §5.4 and §6; phase-4 plan §2).
 *
 * PURE and deterministic. Every amount is an integer number of minor
 * units; sums are checked with BigInt. Nothing here divides, so nothing
 * here rounds: all rounding happened once, in allocate(), when each
 * expense was posted.
 *
 * Neither result is a debt record or a payment. Suggested payments are a
 * plan to settle up; the pairwise breakdown shows how recorded expenses
 * net out between pairs of members.
 */
const { invariantError } = require("../../../utils/split/SplitError");
const { compareMemberIds } = require("./validate");

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** Larger amount first; amounts are safe integers, compared without subtraction. */
const byAmountDesc = (a, b) => (a > b ? -1 : a < b ? 1 : 0);

const isMemberId = (value) => typeof value === "string" && value.length > 0;

const toSafeNumber = (big, what) => {
  if (big > MAX_SAFE || big < -MAX_SAFE) throw invariantError(`${what} is outside the safe integer range.`);
  return Number(big);
};

/**
 * Validates balances (unique member ids, safe integers, Σ = 0) and returns
 * the non-zero ones sorted by member id: [{ memberId, amount }].
 */
const normalizeBalances = (balances) => {
  if (!Array.isArray(balances)) throw invariantError("simplify needs a list of balances.");
  const seen = new Set();
  let total = 0n;
  const rows = [];
  for (const row of balances) {
    if (!row || !isMemberId(row.memberId) || !Number.isSafeInteger(row.balanceMinor)) {
      throw invariantError("Every balance must be a safe integer with a member id.");
    }
    if (seen.has(row.memberId)) throw invariantError("A member appears twice in the balances.");
    seen.add(row.memberId);
    total += BigInt(row.balanceMinor);
    if (row.balanceMinor !== 0) rows.push({ memberId: row.memberId, amount: row.balanceMinor });
  }
  if (total !== 0n) throw invariantError("Balances do not add up to zero (B-1).");
  return rows.sort((a, b) => compareMemberIds(a.memberId, b.memberId));
};

/** Creditors and debtors with a positive `remaining` each. */
const sides = (rows) => ({
  creditors: rows.filter((r) => r.amount > 0).map((r) => ({ memberId: r.memberId, remaining: r.amount })),
  debtors: rows.filter((r) => r.amount < 0).map((r) => ({ memberId: r.memberId, remaining: -r.amount })),
});

/** Index of the largest `remaining`; ties go to the smaller member id. */
const largest = (list) => {
  let best = 0;
  for (let i = 1; i < list.length; i += 1) {
    const order = byAmountDesc(list[i].remaining, list[best].remaining) || compareMemberIds(list[i].memberId, list[best].memberId);
    if (order < 0) best = i;
  }
  return best;
};

/**
 * Largest creditor ↔ largest debtor (financial rules §6, loop only).
 * Each transfer zeroes at least one member, so there are ≤ n − 1.
 */
const settleLoop = ({ creditors, debtors }) => {
  const c = creditors.map((x) => ({ ...x }));
  const d = debtors.map((x) => ({ ...x }));
  const transfers = [];
  while (c.length > 0 && d.length > 0) {
    const ci = largest(c);
    const di = largest(d);
    const amountMinor = Math.min(c[ci].remaining, d[di].remaining);
    transfers.push({ from: d[di].memberId, to: c[ci].memberId, amountMinor });
    c[ci].remaining -= amountMinor;
    d[di].remaining -= amountMinor;
    if (c[ci].remaining === 0) c.splice(ci, 1);
    if (d[di].remaining === 0) d.splice(di, 1);
  }
  if (c.length > 0 || d.length > 0) throw invariantError("Simplification did not settle every balance.");
  return transfers;
};

/** Loop-only simplification of validated balances. */
const loopOnly = (balances) => settleLoop(sides(normalizeBalances(balances)));

/**
 * Exact-match first pass, then the loop. Creditors are visited by
 * (amount DESC, id ASC); each takes the lowest-id unmatched debtor whose
 * debt equals its credit exactly. Removing a pair never changes anyone
 * else's amount, so a single ordered pass equals "restart after each pair".
 */
const exactFirst = (balances) => {
  const { creditors, debtors } = sides(normalizeBalances(balances));
  const orderedCreditors = [...creditors].sort(
    (a, b) => byAmountDesc(a.remaining, b.remaining) || compareMemberIds(a.memberId, b.memberId)
  );
  const debtorsByAmount = new Map();
  for (const debtor of [...debtors].sort((a, b) => compareMemberIds(a.memberId, b.memberId))) {
    if (!debtorsByAmount.has(debtor.remaining)) debtorsByAmount.set(debtor.remaining, []);
    debtorsByAmount.get(debtor.remaining).push(debtor);
  }

  const transfers = [];
  const matched = new Set();
  for (const creditor of orderedCreditors) {
    const candidates = debtorsByAmount.get(creditor.remaining);
    if (!candidates || candidates.length === 0) continue;
    const debtor = candidates.shift(); // lowest id: the list is sorted by id
    transfers.push({ from: debtor.memberId, to: creditor.memberId, amountMinor: creditor.remaining });
    matched.add(creditor.memberId);
    matched.add(debtor.memberId);
  }
  const rest = settleLoop({
    creditors: creditors.filter((x) => !matched.has(x.memberId)),
    debtors: debtors.filter((x) => !matched.has(x.memberId)),
  });
  return transfers.concat(rest);
};

/**
 * Checks a list of transfers against balances: every amount is a positive
 * safe integer between two different members, and for every member
 * Σ incoming − Σ outgoing = balance (a creditor, balance > 0, receives
 * exactly what it is owed; a debtor, balance < 0, pays exactly what it owes).
 */
const assertTransfersSettle = (balances, transfers) => {
  const expected = new Map(balances.map((b) => [b.memberId, BigInt(b.balanceMinor)]));
  const flow = new Map();
  for (const t of transfers) {
    if (!isMemberId(t.from) || !isMemberId(t.to) || t.from === t.to) {
      throw invariantError("A suggested payment must be between two different members.");
    }
    if (!Number.isSafeInteger(t.amountMinor) || t.amountMinor <= 0) {
      throw invariantError("A suggested payment must be a positive safe integer.");
    }
    if (!expected.has(t.from) || !expected.has(t.to)) throw invariantError("A suggested payment names an unknown member.");
    flow.set(t.to, (flow.get(t.to) || 0n) + BigInt(t.amountMinor));
    flow.set(t.from, (flow.get(t.from) || 0n) - BigInt(t.amountMinor));
  }
  for (const [memberId, balance] of expected) {
    if ((flow.get(memberId) || 0n) !== balance) throw invariantError("Suggested payments change a member's balance.");
  }
  return true;
};

/**
 * Suggested payments (financial rules §6): exact-match first pass, then
 * the loop, never longer than the loop alone (ties prefer exact-first).
 *
 *   SIM-1: A −10000, B 0, C +10000 → [{ from: "A", to: "C", amountMinor: 10000 }]
 *
 * @param {{ memberId: string, balanceMinor: number }[]} balances — Σ = 0
 * @returns {{ from: string, to: string, amountMinor: number }[]}
 */
const simplify = (balances) => {
  const nonZero = normalizeBalances(balances).length;
  const exact = exactFirst(balances);
  const loop = loopOnly(balances);
  const transfers = exact.length <= loop.length ? exact : loop;
  if (nonZero > 0 && transfers.length > nonZero - 1) throw invariantError("Simplification produced more than n − 1 payments.");
  assertTransfersSettle(balances, transfers);
  return transfers;
};

/**
 * Pairwise balance breakdown (financial rules §5.4): sums edges per
 * direction, nets each pair, drops pairs that net to zero.
 * Order: amount DESC, from ASC, to ASC.
 *
 * @param {{ from: string, to: string, amountMinor: number }[]} edges — positive safe integers
 * @returns {{ from: string, to: string, amountMinor: number }[]}
 */
const nettedPairs = (edges) => {
  if (!Array.isArray(edges)) throw invariantError("nettedPairs needs a list of edges.");
  const pairs = new Map(); // "lo\u0000hi" → { lo, hi, net: Σ lo→hi − Σ hi→lo }
  for (const edge of edges) {
    if (!edge || !isMemberId(edge.from) || !isMemberId(edge.to) || edge.from === edge.to) {
      throw invariantError("Every edge must be between two different members.");
    }
    if (!Number.isSafeInteger(edge.amountMinor) || edge.amountMinor <= 0) {
      throw invariantError("Every edge must be a positive safe integer.");
    }
    const forward = compareMemberIds(edge.from, edge.to) < 0;
    const lo = forward ? edge.from : edge.to;
    const hi = forward ? edge.to : edge.from;
    const key = `${lo}\u0000${hi}`;
    if (!pairs.has(key)) pairs.set(key, { lo, hi, net: 0n });
    const pair = pairs.get(key);
    pair.net += forward ? BigInt(edge.amountMinor) : -BigInt(edge.amountMinor);
  }
  const rows = [];
  for (const { lo, hi, net } of pairs.values()) {
    if (net > 0n) rows.push({ from: lo, to: hi, amountMinor: toSafeNumber(net, "A pairwise amount") });
    if (net < 0n) rows.push({ from: hi, to: lo, amountMinor: toSafeNumber(-net, "A pairwise amount") });
  }
  return rows.sort(
    (a, b) => byAmountDesc(a.amountMinor, b.amountMinor) || compareMemberIds(a.from, b.from) || compareMemberIds(a.to, b.to)
  );
};

module.exports = { simplify, nettedPairs, loopOnly, exactFirst, assertTransfersSettle };
