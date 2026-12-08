/**
 * Independent reference implementations used only by tests.
 *
 * They are deliberately written differently from the engine (a slow,
 * step-by-step greedy loop instead of a sort) so that a mistake in one is
 * unlikely to be repeated in the other. All arithmetic is BigInt.
 */

/**
 * Hamilton allocation: hand out the floors, then give the leftover minor
 * units one at a time to the member with the largest remainder that has
 * not received one yet; ties go to the smaller member id.
 */
const referenceAllocate = (total, weights, keys) => {
  const T = BigInt(total);
  const W = weights.reduce((sum, w) => sum + BigInt(w), 0n);
  const floors = weights.map((w) => (T * BigInt(w)) / W);
  const remainders = weights.map((w) => (T * BigInt(w)) % W);
  let leftover = T - floors.reduce((sum, q) => sum + q, 0n);
  const bumped = new Set();

  while (leftover > 0n) {
    let best = -1;
    for (let i = 0; i < weights.length; i += 1) {
      if (weights[i] === 0 || bumped.has(i)) continue;
      if (
        best === -1 ||
        remainders[i] > remainders[best] ||
        (remainders[i] === remainders[best] && keys[i] < keys[best])
      ) {
        best = i;
      }
    }
    floors[best] += 1n;
    bumped.add(best);
    leftover -= 1n;
  }
  return floors.map(Number);
};

/** Itemized split computed from the formula in financial rules §3.5. */
const referenceItemized = (items, adjustments = {}) => {
  const subtotals = new Map();
  let itemsTotal = 0n;
  for (const item of items) {
    const consumers = item.consumers
      .map((c) => ({ memberId: c.memberId, units: c.shareUnits === undefined ? 100 : c.shareUnits }))
      .filter((c) => c.units > 0);
    const parts = referenceAllocate(
      item.amountMinor,
      consumers.map((c) => c.units),
      consumers.map((c) => c.memberId)
    );
    consumers.forEach((c, i) => subtotals.set(c.memberId, (subtotals.get(c.memberId) || 0n) + BigInt(parts[i])));
    itemsTotal += BigInt(item.amountMinor);
  }
  const extra =
    BigInt(adjustments.taxMinor || 0) +
    BigInt(adjustments.serviceMinor || 0) +
    BigInt(adjustments.tipMinor || 0) -
    BigInt(adjustments.discountMinor || 0);

  const ids = [...subtotals.keys()];
  const subs = ids.map((id) => Number(subtotals.get(id)));
  const magnitude = extra < 0n ? -extra : extra;
  const portions = magnitude === 0n ? ids.map(() => 0) : referenceAllocate(Number(magnitude), subs, ids);
  const result = new Map();
  ids.forEach((id, i) => result.set(id, subs[i] + (extra < 0n ? -portions[i] : portions[i])));
  return { shares: result, itemsTotal, extra };
};

/**
 * Reference outcome of a split under the minimum-share rule (financial
 * rules §3.0): the included participants (weight > 0) in first-appearance
 * order, the computed share of each, and the ids whose share would be 0.
 * If `zeroShareMemberIds` is non-empty the engine must reject the split
 * with AMOUNT_TOO_SMALL_FOR_PARTICIPANTS and exactly those ids.
 */
const referenceSplit = (amountMinor, splitMethod, splitInput) => {
  let participants;
  let shares;
  if (splitMethod === "equal") {
    participants = [...splitInput.participants];
    const parts = referenceAllocate(amountMinor, participants.map(() => 1), participants);
    shares = new Map(participants.map((id, i) => [id, parts[i]]));
  } else if (splitMethod === "exact") {
    participants = splitInput.exact.map((e) => e.memberId);
    shares = new Map(splitInput.exact.map((e) => [e.memberId, e.amountMinor]));
  } else if (splitMethod === "percentage" || splitMethod === "shares") {
    const entries = splitMethod === "percentage" ? splitInput.percent : splitInput.shares;
    const weights = entries.map((e) => (splitMethod === "percentage" ? e.bps : e.shareUnits));
    const parts = referenceAllocate(amountMinor, weights, entries.map((e) => e.memberId));
    participants = entries.filter((_, i) => weights[i] > 0).map((e) => e.memberId);
    shares = new Map(entries.map((e, i) => [e.memberId, parts[i]]));
  } else if (splitMethod === "itemized") {
    shares = referenceItemized(splitInput.items, splitInput.adjustments).shares;
    participants = [...shares.keys()];
  } else {
    throw new Error(`unknown split method ${splitMethod}`);
  }
  const zeroShareMemberIds = participants.filter((id) => shares.get(id) === 0);
  return { participants, shares, zeroShareMemberIds };
};

/** floor(total × weight / Σweights) with BigInt. */
const exactFloor = (total, weight, weightTotal) => (BigInt(total) * BigInt(weight)) / BigInt(weightTotal);

const toMap = (shares) => new Map(shares.map((s) => [s.memberId, s.shareMinor]));

/* ------------------------------------------------------------------ */
/* Phase 4: pairwise breakdown and suggested payments (rules §5.4, §6) */
/* ------------------------------------------------------------------ */

const idLess = (a, b) => a < b;

/** Largest-creditor / largest-debtor loop over a Map(memberId → BigInt balance), rescanning every step. */
const referenceLoop = (balanceMap) => {
  const left = new Map([...balanceMap].filter(([, v]) => v !== 0n));
  const out = [];
  for (;;) {
    let creditor = null;
    let debtor = null;
    for (const [id, v] of left) {
      if (v > 0n && (creditor === null || v > left.get(creditor) || (v === left.get(creditor) && idLess(id, creditor)))) creditor = id;
      if (v < 0n && (debtor === null || -v > -left.get(debtor) || (v === left.get(debtor) && idLess(id, debtor)))) debtor = id;
    }
    if (creditor === null && debtor === null) return out;
    if (creditor === null || debtor === null) throw new Error("reference loop: unbalanced input");
    const c = left.get(creditor);
    const d = -left.get(debtor);
    const x = c < d ? c : d;
    out.push({ from: debtor, to: creditor, amountMinor: Number(x) });
    left.set(creditor, c - x);
    left.set(debtor, -(d - x));
    if (left.get(creditor) === 0n) left.delete(creditor);
    if (left.get(debtor) === 0n) left.delete(debtor);
  }
};

/** Exact-match pass exactly as specified: restart from the top after every pair. */
const referenceExactFirst = (balanceMap) => {
  const left = new Map([...balanceMap].filter(([, v]) => v !== 0n));
  const out = [];
  let found = true;
  while (found) {
    found = false;
    const creditors = [...left].filter(([, v]) => v > 0n).sort(([a, va], [b, vb]) => (va > vb ? -1 : va < vb ? 1 : idLess(a, b) ? -1 : 1));
    for (const [cid, cv] of creditors) {
      const match = [...left].filter(([, v]) => v === -cv).map(([id]) => id).sort((a, b) => (idLess(a, b) ? -1 : 1))[0];
      if (match !== undefined) {
        out.push({ from: match, to: cid, amountMinor: Number(cv) });
        left.delete(cid);
        left.delete(match);
        found = true;
        break;
      }
    }
  }
  return out.concat(referenceLoop(left));
};

/** Reference simplification: exact-first unless the loop alone is shorter. */
const referenceSimplify = (balances) => {
  const map = new Map(balances.map((b) => [b.memberId, BigInt(b.balanceMinor)]));
  const exact = referenceExactFirst(map);
  const loop = referenceLoop(map);
  return { result: exact.length <= loop.length ? exact : loop, exact, loop };
};

/**
 * Minimum number of transfers that settles `values` (non-zero BigInt-safe
 * numbers summing to 0): n − (max number of disjoint zero-sum groups),
 * by DP over subsets. Only for n ≤ 12.
 */
const minimumTransfers = (values) => {
  const n = values.length;
  if (n === 0) return 0;
  if (n > 12) throw new Error("minimumTransfers is only for n ≤ 12");
  const size = 1 << n;
  const sums = new Array(size).fill(0n);
  for (let s = 1; s < size; s += 1) {
    const low = s & -s;
    sums[s] = sums[s ^ low] + BigInt(values[31 - Math.clz32(low)]);
  }
  const groups = new Array(size).fill(0);
  for (let s = 1; s < size; s += 1) {
    let best = 0;
    for (let i = 0; i < n; i += 1) if (s & (1 << i)) best = Math.max(best, groups[s ^ (1 << i)]);
    groups[s] = best + (sums[s] === 0n ? 1 : 0);
  }
  return n - groups[size - 1];
};

/** Pairwise breakdown from a dense BigInt matrix of edge totals. */
const referenceNettedPairs = (edges) => {
  const ids = [...new Set(edges.flatMap((e) => [e.from, e.to]))].sort((a, b) => (idLess(a, b) ? -1 : 1));
  const matrix = new Map(ids.map((a) => [a, new Map(ids.map((b) => [b, 0n]))]));
  for (const e of edges) matrix.get(e.from).set(e.to, matrix.get(e.from).get(e.to) + BigInt(e.amountMinor));
  const rows = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const net = matrix.get(ids[i]).get(ids[j]) - matrix.get(ids[j]).get(ids[i]);
      if (net > 0n) rows.push({ from: ids[i], to: ids[j], amountMinor: Number(net) });
      if (net < 0n) rows.push({ from: ids[j], to: ids[i], amountMinor: Number(-net) });
    }
  }
  return rows.sort((a, b) =>
    a.amountMinor !== b.amountMinor ? (a.amountMinor > b.amountMinor ? -1 : 1) : a.from !== b.from ? (idLess(a.from, b.from) ? -1 : 1) : idLess(a.to, b.to) ? -1 : 1
  );
};

/** Σ incoming − Σ outgoing per member, BigInt. */
const flowsOf = (transfers) => {
  const flow = new Map();
  for (const t of transfers) {
    flow.set(t.to, (flow.get(t.to) || 0n) + BigInt(t.amountMinor));
    flow.set(t.from, (flow.get(t.from) || 0n) - BigInt(t.amountMinor));
  }
  return flow;
};

module.exports = {
  referenceAllocate,
  referenceItemized,
  referenceSplit,
  exactFloor,
  toMap,
  referenceLoop,
  referenceExactFirst,
  referenceSimplify,
  minimumTransfers,
  referenceNettedPairs,
  flowsOf,
};
