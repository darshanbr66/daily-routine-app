/**
 * Ledger postings and pairwise edges of one financial event
 * (financial rules §5.1, §5.2, §10; invariants N-1 and N-2).
 *
 * Pure and deterministic. Every value is an integer number of minor
 * units; sums are checked with BigInt.
 */
const { invariantError } = require("../../../utils/split/SplitError");
const { compareMemberIds, sumBig } = require("./validate");

/**
 * Pairwise decomposition (§5.2): creditors (net > 0) sorted by net DESC,
 * id ASC; debtors (net < 0) sorted by |net| DESC, id ASC; two-pointer
 * match. Each edge is { from: debtor, to: creditor, amountMinor > 0 }.
 *
 *   M-1: nets A +100000, B 0, C −100000 → [{ from: C, to: A, amountMinor: 100000 }]
 *
 * @param {{ memberId: string, netMinor: number }[]} nets — Σ netMinor = 0
 */
const computeEdges = (nets) => {
  if (!Array.isArray(nets)) throw invariantError("computeEdges needs a list of nets.");
  for (const row of nets) {
    if (!row || typeof row.memberId !== "string" || !Number.isSafeInteger(row.netMinor)) {
      throw invariantError("Every net must be a safe integer with a member id.");
    }
  }
  if (sumBig(nets.map((row) => row.netMinor)) !== 0n) {
    throw invariantError("Net amounts do not add up to zero (N-1).");
  }

  const creditors = nets
    .filter((row) => row.netMinor > 0)
    .map((row) => ({ memberId: row.memberId, remaining: row.netMinor }))
    .sort((a, b) => b.remaining - a.remaining || compareMemberIds(a.memberId, b.memberId));
  const debtors = nets
    .filter((row) => row.netMinor < 0)
    .map((row) => ({ memberId: row.memberId, remaining: -row.netMinor }))
    .sort((a, b) => b.remaining - a.remaining || compareMemberIds(a.memberId, b.memberId));

  const edges = [];
  let c = 0;
  let d = 0;
  while (c < creditors.length && d < debtors.length) {
    const amountMinor = Math.min(creditors[c].remaining, debtors[d].remaining);
    edges.push({ from: debtors[d].memberId, to: creditors[c].memberId, amountMinor });
    creditors[c].remaining -= amountMinor;
    debtors[d].remaining -= amountMinor;
    if (creditors[c].remaining === 0) c += 1;
    if (debtors[d].remaining === 0) d += 1;
  }
  if (c !== creditors.length || d !== debtors.length) {
    throw invariantError("Pairwise decomposition did not consume every net (N-2).");
  }
  assertEdgesMatchPostings(postingsFromNets(nets), edges);
  return edges;
};

/** Postings of an expense: one per member with a non-zero net, sorted by member id. */
const postingsFromNets = (nets) =>
  nets
    .filter((row) => row.netMinor !== 0)
    .map((row) => ({ memberId: row.memberId, deltaMinor: row.netMinor }))
    .sort((a, b) => compareMemberIds(a.memberId, b.memberId));

/**
 * N-1 and N-2 for a ledger entry: Σ postings = 0, every edge > 0, and for
 * each member Σ incoming − Σ outgoing edges = its posting.
 */
const assertEdgesMatchPostings = (postings, edges) => {
  const seen = new Set();
  for (const posting of postings) {
    if (typeof posting.memberId !== "string" || !Number.isSafeInteger(posting.deltaMinor) || posting.deltaMinor === 0) {
      throw invariantError("Every posting must be a non-zero safe integer with a member id.");
    }
    if (seen.has(posting.memberId)) throw invariantError("A member appears twice in the postings.");
    seen.add(posting.memberId);
  }
  if (sumBig(postings.map((posting) => posting.deltaMinor)) !== 0n) {
    throw invariantError("Ledger postings do not add up to zero (N-1).");
  }
  const flow = new Map();
  for (const edge of edges) {
    if (!Number.isSafeInteger(edge.amountMinor) || edge.amountMinor <= 0 || edge.from === edge.to) {
      throw invariantError("Every edge must be a positive amount between two different members.");
    }
    flow.set(edge.to, (flow.get(edge.to) || 0n) + BigInt(edge.amountMinor));
    flow.set(edge.from, (flow.get(edge.from) || 0n) - BigInt(edge.amountMinor));
  }
  const expected = new Map(postings.map((posting) => [posting.memberId, BigInt(posting.deltaMinor)]));
  for (const memberId of new Set([...flow.keys(), ...expected.keys()])) {
    if ((flow.get(memberId) || 0n) !== (expected.get(memberId) || 0n)) {
      throw invariantError("Edges are inconsistent with the postings (N-2).");
    }
  }
  return true;
};

/**
 * Everything a ledger entry needs for one expense, from the engine's nets.
 * @returns {{ postings: {memberId, deltaMinor}[], edges: {from, to, amountMinor}[] }}
 */
const entryFromNets = (nets) => ({ postings: postingsFromNets(nets), edges: computeEdges(nets) });

/** The exact negation of an entry: reversal postings and reversed edges. */
const negateEntry = ({ postings, edges }) => {
  assertEdgesMatchPostings(postings, edges);
  return {
    postings: postings.map((posting) => ({ memberId: posting.memberId, deltaMinor: -posting.deltaMinor })),
    edges: edges.map((edge) => ({ from: edge.to, to: edge.from, amountMinor: edge.amountMinor })),
  };
};

module.exports = { computeEdges, postingsFromNets, entryFromNets, negateEntry, assertEdgesMatchPostings };
