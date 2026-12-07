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

/** floor(total × weight / Σweights) with BigInt. */
const exactFloor = (total, weight, weightTotal) => (BigInt(total) * BigInt(weight)) / BigInt(weightTotal);

const toMap = (shares) => new Map(shares.map((s) => [s.memberId, s.shareMinor]));

module.exports = { referenceAllocate, referenceItemized, exactFloor, toMap };
