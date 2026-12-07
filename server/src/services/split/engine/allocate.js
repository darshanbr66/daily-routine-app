/**
 * The single rounding function of Split & Settle (financial rules §2,
 * ADR-003). Every split method, tax/tip distribution and "split payment
 * equally" goes through `allocate`; no other code rounds money.
 *
 * Largest-remainder (Hamilton) method
 * ----------------------------------
 *   W     = Σ weights                                   (must be > 0)
 *   num_i = total × w_i                                 (BigInt: can exceed 2^53)
 *   q_i   = floor(num_i / W)      r_i = num_i mod W     (0 ≤ r_i < W)
 *   R     = total − Σ q_i                               (0 ≤ R < count of w_i > 0)
 *   Give +1 minor unit to the first R members with w_i > 0, ordered by
 *   (r_i descending, member id ascending).
 *
 * Guarantees (property-tested):
 *   P-1 Σ shares = total exactly.
 *   P-2 share_i ∈ { floor(total·w_i/W), floor(total·w_i/W) + 1 }.
 *   P-3 w_i = 0 ⇒ share_i = 0.
 *   P-4 the result per key doesn't depend on input order.
 *   P-5 equal weights ⇒ shares differ by at most 1.
 *   P-6 w_i > w_j ⇒ share_i ≥ share_j (equal weights: see P-5).
 *
 * Tie-break: equal remainders go to the smaller member id (plain
 * code-unit order, which is ObjectId hex order). At most 1 minor unit per
 * person per allocation is affected.
 */
const { validationError, invariantError } = require("../../../utils/split/SplitError");
const { compareMemberIds } = require("./validate");

/**
 * @param {number}   total   integer ≥ 0 (minor units)
 * @param {number[]} weights integers ≥ 0, at least one > 0
 * @param {string[]} keys    unique non-empty member ids, same length as weights
 * @returns {number[]} shares, aligned with the inputs
 */
const allocate = (total, weights, keys) => {
  if (!Number.isSafeInteger(total) || total < 0) {
    throw validationError("total", "The total must be a whole number ≥ 0.");
  }
  if (!Array.isArray(weights) || !Array.isArray(keys) || weights.length === 0 || weights.length !== keys.length) {
    throw validationError("weights", "Weights and keys must be non-empty lists of the same length.");
  }

  const count = weights.length;
  const bigWeights = new Array(count);
  const seen = new Set();
  let weightTotal = 0n;

  for (let i = 0; i < count; i += 1) {
    const weight = weights[i];
    const key = keys[i];
    if (!Number.isSafeInteger(weight) || weight < 0) {
      throw validationError(`weights[${i}]`, "Each weight must be a whole number ≥ 0.");
    }
    if (typeof key !== "string" || key.length === 0 || seen.has(key)) {
      throw validationError(`keys[${i}]`, "Keys must be unique, non-empty strings.");
    }
    seen.add(key);
    bigWeights[i] = BigInt(weight);
    weightTotal += bigWeights[i];
  }
  if (weightTotal === 0n) {
    throw validationError("weights", "At least one weight must be greater than 0.");
  }

  const bigTotal = BigInt(total);
  const quotients = new Array(count);
  const remainders = new Array(count);
  let assigned = 0n;

  for (let i = 0; i < count; i += 1) {
    const numerator = bigTotal * bigWeights[i];
    quotients[i] = numerator / weightTotal; // BigInt division floors for values ≥ 0
    remainders[i] = numerator % weightTotal;
    assigned += quotients[i];
  }

  const eligible = [];
  for (let i = 0; i < count; i += 1) if (bigWeights[i] > 0n) eligible.push(i);

  const leftover = bigTotal - assigned;
  if (leftover < 0n || leftover >= BigInt(eligible.length)) {
    throw invariantError("Allocation remainder out of range.");
  }

  eligible.sort((a, b) => {
    if (remainders[a] !== remainders[b]) return remainders[a] > remainders[b] ? -1 : 1;
    return compareMemberIds(keys[a], keys[b]);
  });
  for (let j = 0; j < Number(leftover); j += 1) quotients[eligible[j]] += 1n;

  let check = 0n;
  const shares = quotients.map((quotient) => {
    check += quotient;
    return Number(quotient); // each ≤ total, so always a safe integer
  });
  if (check !== bigTotal) throw invariantError("Allocation does not add up to the total.");
  return shares;
};

module.exports = { allocate };
