/**
 * The five split methods (financial rules §3).
 *
 * Every method returns
 *   { shares: [{ memberId, shareMinor }], warnings: [...], details? }
 * with Σ shareMinor = amountMinor exactly and every shareMinor ≥ 1.
 * Every included participant appears in `shares`; if that is impossible
 * the split is rejected (AMOUNT_TOO_SMALL_FOR_PARTICIPANTS), never
 * repaired. Shares are listed in the order members first appear in the
 * input.
 *
 * Methods compute weights and call `allocate` (the only rounding); they
 * never round, clamp or adjust a value themselves. Inconsistent input
 * (totals that don't match, invalid shares or percentages) is rejected.
 */
const { financialError, invariantError, validationError } = require("../../../utils/split/SplitError");
const { allocate } = require("./allocate");
const { requireEnabledCurrency } = require("./currencies");
const {
  LIMITS,
  requireObject,
  requireKeys,
  requireArray,
  requireMemberId,
  requireUniqueMembers,
  requireAmountMinor,
  requireNonNegativeMinor,
  sumBig,
  toSafeNumber,
} = require("./validate");

const SPLIT_METHODS = Object.freeze(["equal", "exact", "percentage", "shares", "itemized"]);

/**
 * Minimum-share rule (financial rules §3.0, MS-1…MS-4): every included
 * participant must end up with at least 1 minor unit. The engine never
 * creates a 0 share and never removes an included participant; when the
 * amount can't give everyone ≥ 1 paisa the whole split is rejected.
 */
const amountTooSmallError = (amountMinor, participantCount, zeroShareMemberIds, extraDetails = {}) =>
  financialError(
    "AMOUNT_TOO_SMALL_FOR_PARTICIPANTS",
    "The amount is too small to give every person in the split at least one paisa. " +
      "Increase the amount, change the split, or remove people from it.",
    { amountMinor, participantCount, zeroShareMemberIds, ...extraDetails }
  );

/**
 * Checks the conservation invariant and the minimum-share rule.
 *
 * entries: [{ memberId, shareMinor, participating }] — `participating`
 * is false only for members explicitly entered with 0% / 0 share units
 * (not taking part; they are omitted from the result). A participating
 * member whose computed share is 0 makes the whole split fail with
 * AMOUNT_TOO_SMALL_FOR_PARTICIPANTS (MS-1).
 */
const finalizeShares = (amountMinor, entries, extraDetails) => {
  const shares = [];
  const zeroShareMemberIds = [];
  let participantCount = 0;
  let total = 0n;

  for (const entry of entries) {
    if (!Number.isSafeInteger(entry.shareMinor) || entry.shareMinor < 0) {
      throw invariantError("A computed share is negative or not a whole number.", {
        memberId: entry.memberId,
      });
    }
    total += BigInt(entry.shareMinor);
    if (entry.participating) {
      participantCount += 1;
      if (entry.shareMinor === 0) zeroShareMemberIds.push(entry.memberId);
      else shares.push({ memberId: entry.memberId, shareMinor: entry.shareMinor });
    } else if (entry.shareMinor !== 0) {
      throw invariantError("A non-participating member received a share.", { memberId: entry.memberId });
    }
  }

  if (total !== BigInt(amountMinor)) {
    throw invariantError("Computed shares do not add up to the expense amount.", {
      amountMinor,
      sharesMinor: toSafeNumber(total, "Share total"),
    });
  }
  if (zeroShareMemberIds.length > 0) {
    throw amountTooSmallError(amountMinor, participantCount, zeroShareMemberIds, extraDetails);
  }
  if (shares.length === 0 || shares.length !== participantCount) {
    throw invariantError("Not every participant received a share.");
  }
  return { shares, warnings: [] };
};

/** Reads `[{ memberId, <valueKey> }]` entries with ids validated and unique. */
const readMemberEntries = (list, field, valueKey) => {
  requireArray(list, field, { min: 1, max: LIMITS.MAX_PARTICIPANTS });
  const entries = list.map((entry, index) => {
    const entryField = `${field}[${index}]`;
    requireObject(entry, entryField);
    requireKeys(entry, entryField, ["memberId", valueKey]);
    return {
      memberId: requireMemberId(entry.memberId, `${entryField}.memberId`),
      value: entry[valueKey],
      field: `${entryField}.${valueKey}`,
    };
  });
  requireUniqueMembers(entries.map((entry) => entry.memberId), field);
  return entries;
};

const requireShareUnits = (value, field, { allowZero }) => {
  const min = allowZero ? 0 : LIMITS.MIN_SHARE_UNITS;
  if (!Number.isSafeInteger(value) || value < min || value > LIMITS.MAX_SHARE_UNITS) {
    throw financialError(
      "INVALID_SHARE_UNITS",
      `${field} must be a whole number of share units from ${min} to ${LIMITS.MAX_SHARE_UNITS} (100 units = 1 share).`,
      { field, minShareUnits: min, maxShareUnits: LIMITS.MAX_SHARE_UNITS }
    );
  }
  return value;
};

/* ------------------------------------------------------------------ */
/* Equal — weight 1 per participant (§3.1)                             */
/* ------------------------------------------------------------------ */

const splitEqual = (amountMinor, splitInput) => {
  requireObject(splitInput, "splitInput");
  requireKeys(splitInput, "splitInput", ["participants"]);
  const field = "splitInput.participants";
  requireArray(splitInput.participants, field, { min: 1, max: LIMITS.MAX_PARTICIPANTS });
  const memberIds = splitInput.participants.map((id, index) => requireMemberId(id, `${field}[${index}]`));
  requireUniqueMembers(memberIds, field);

  const amounts = allocate(amountMinor, memberIds.map(() => 1), memberIds);
  // Equal weights: everyone gets ≥ 1 paisa exactly when amountMinor ≥ participants (MS-2).
  return finalizeShares(
    amountMinor,
    memberIds.map((memberId, i) => ({ memberId, shareMinor: amounts[i], participating: true })),
    { minimumAmountMinor: memberIds.length }
  );
};

/* ------------------------------------------------------------------ */
/* Exact amounts — Σ entered = total, never adjusted (§3.2)            */
/* ------------------------------------------------------------------ */

const splitExact = (amountMinor, splitInput, currency) => {
  requireObject(splitInput, "splitInput");
  requireKeys(splitInput, "splitInput", ["exact"]);
  const entries = readMemberEntries(splitInput.exact, "splitInput.exact", "amountMinor");
  for (const entry of entries) requireAmountMinor(entry.value, currency, entry.field); // 0 rejected (§9 #4)

  const actual = sumBig(entries.map((entry) => entry.value));
  if (actual !== BigInt(amountMinor)) {
    throw financialError("SPLIT_TOTAL_MISMATCH", "The amounts must add up exactly to the expense total.", {
      expectedMinor: amountMinor,
      actualMinor: toSafeNumber(actual, "Exact total"),
      differenceMinor: toSafeNumber(actual - BigInt(amountMinor), "Difference"),
    });
  }
  return finalizeShares(
    amountMinor,
    entries.map((entry) => ({ memberId: entry.memberId, shareMinor: entry.value, participating: true }))
  );
};

/* ------------------------------------------------------------------ */
/* Percentage — basis points, Σ = 10 000 exactly (§3.3)                */
/* ------------------------------------------------------------------ */

const splitPercentage = (amountMinor, splitInput) => {
  requireObject(splitInput, "splitInput");
  requireKeys(splitInput, "splitInput", ["percent"]);
  const entries = readMemberEntries(splitInput.percent, "splitInput.percent", "bps");
  for (const entry of entries) {
    if (!Number.isSafeInteger(entry.value) || entry.value < 0 || entry.value > LIMITS.BPS_TOTAL) {
      throw financialError(
        "INVALID_PERCENT",
        `${entry.field} must be whole basis points from 0 to ${LIMITS.BPS_TOTAL} (10000 = 100%).`,
        { field: entry.field, minBps: 0, maxBps: LIMITS.BPS_TOTAL }
      );
    }
  }

  const actualBps = sumBig(entries.map((entry) => entry.value));
  if (actualBps !== BigInt(LIMITS.BPS_TOTAL)) {
    throw financialError("PERCENT_TOTAL_MISMATCH", "The percentages must add up to exactly 100%.", {
      expectedBps: LIMITS.BPS_TOTAL,
      actualBps: Number(actualBps),
      differenceBps: Number(actualBps) - LIMITS.BPS_TOTAL,
    });
  }

  const weights = entries.map((entry) => entry.value);
  const amounts = allocate(amountMinor, weights, entries.map((entry) => entry.memberId));
  return finalizeShares(
    amountMinor,
    entries.map((entry, i) => ({ memberId: entry.memberId, shareMinor: amounts[i], participating: weights[i] > 0 }))
  );
};

/* ------------------------------------------------------------------ */
/* Shares — integer share units, 100 = 1 share (§3.4)                  */
/* ------------------------------------------------------------------ */

const splitShares = (amountMinor, splitInput) => {
  requireObject(splitInput, "splitInput");
  requireKeys(splitInput, "splitInput", ["shares"]);
  const entries = readMemberEntries(splitInput.shares, "splitInput.shares", "shareUnits");
  for (const entry of entries) requireShareUnits(entry.value, entry.field, { allowZero: true });

  const weights = entries.map((entry) => entry.value);
  if (weights.every((weight) => weight === 0)) {
    throw financialError("INVALID_SHARE_UNITS", "At least one person needs a share above 0.", {
      field: "splitInput.shares",
    });
  }
  const amounts = allocate(amountMinor, weights, entries.map((entry) => entry.memberId));
  return finalizeShares(
    amountMinor,
    entries.map((entry, i) => ({ memberId: entry.memberId, shareMinor: amounts[i], participating: weights[i] > 0 }))
  );
};

/* ------------------------------------------------------------------ */
/* Itemized — items, then tax/service/tip/discount (§3.5)              */
/* ------------------------------------------------------------------ */

const ADJUSTMENT_KEYS = Object.freeze(["taxMinor", "serviceMinor", "tipMinor", "discountMinor"]);

/**
 *   1. itemShares = allocate(item.amountMinor, consumer share units (default 100), consumers)
 *   2. subtotal_u = Σ itemShares_u ;  S = Σ item amounts
 *   3. E = tax + service + tip − discount
 *   4. require E ≥ −S                          else DISCOUNT_TOO_LARGE
 *   5. require amountMinor = S + E             else ITEMIZED_TOTAL_MISMATCH
 *   6. E ≥ 0: share_u = subtotal_u + allocate(E, subtotals)_u
 *      E < 0: share_u = subtotal_u − allocate(−E, subtotals)_u
 *
 * Tax, service, tip and discount are netted into E and distributed in ONE
 * allocation, proportional to each person's item subtotal. Separate
 * allocations would round up to four times per person and could round a
 * discount and a charge in opposite directions.
 *
 * Non-negativity (P-7): allocate(−E)_u ≤ ceil(−E·s_u/S) ≤ s_u when −E ≤ S.
 */
const splitItemized = (amountMinor, splitInput, currency) => {
  requireObject(splitInput, "splitInput");
  requireKeys(splitInput, "splitInput", ["items", "adjustments"], ["items"]);
  requireArray(splitInput.items, "splitInput.items", { min: 1, max: LIMITS.MAX_ITEMS });

  const subtotals = new Map(); // memberId → BigInt, in first-appearance order
  let itemsTotal = 0n;

  splitInput.items.forEach((item, index) => {
    const field = `splitInput.items[${index}]`;
    requireObject(item, field);
    requireKeys(item, field, ["label", "amountMinor", "consumers"]);
    if (typeof item.label !== "string" || item.label.trim().length === 0 || item.label.length > LIMITS.MAX_ITEM_LABEL_LENGTH) {
      throw validationError(`${field}.label`, `Each item needs a name of 1–${LIMITS.MAX_ITEM_LABEL_LENGTH} characters.`);
    }
    requireAmountMinor(item.amountMinor, currency, `${field}.amountMinor`);

    const consumersField = `${field}.consumers`;
    requireArray(item.consumers, consumersField, { max: LIMITS.MAX_CONSUMERS_PER_ITEM });
    const consumers = item.consumers.map((consumer, consumerIndex) => {
      const consumerField = `${consumersField}[${consumerIndex}]`;
      requireObject(consumer, consumerField);
      requireKeys(consumer, consumerField, ["memberId", "shareUnits"], ["memberId"]);
      return {
        memberId: requireMemberId(consumer.memberId, `${consumerField}.memberId`),
        shareUnits:
          consumer.shareUnits === undefined
            ? LIMITS.SHARE_UNITS_PER_SHARE
            : requireShareUnits(consumer.shareUnits, `${consumerField}.shareUnits`, { allowZero: true }),
      };
    });
    requireUniqueMembers(consumers.map((consumer) => consumer.memberId), consumersField);

    const active = consumers.filter((consumer) => consumer.shareUnits > 0);
    if (active.length === 0) {
      throw financialError("ITEM_WITHOUT_CONSUMER", "Every item needs at least one person who had it.", {
        field: consumersField,
        itemIndex: index,
      });
    }

    const amounts = allocate(
      item.amountMinor,
      active.map((consumer) => consumer.shareUnits),
      active.map((consumer) => consumer.memberId)
    );
    active.forEach((consumer, i) => {
      subtotals.set(consumer.memberId, (subtotals.get(consumer.memberId) || 0n) + BigInt(amounts[i]));
    });
    itemsTotal += BigInt(item.amountMinor);
  });

  if (subtotals.size > LIMITS.MAX_PARTICIPANTS) {
    throw validationError("splitInput.items", `An itemized expense can include at most ${LIMITS.MAX_PARTICIPANTS} people.`);
  }

  const adjustments = splitInput.adjustments === undefined ? {} : splitInput.adjustments;
  requireObject(adjustments, "splitInput.adjustments");
  requireKeys(adjustments, "splitInput.adjustments", ADJUSTMENT_KEYS, []);
  const adjustment = {};
  for (const key of ADJUSTMENT_KEYS) {
    adjustment[key] =
      adjustments[key] === undefined ? 0 : requireNonNegativeMinor(adjustments[key], currency, `splitInput.adjustments.${key}`);
  }

  const charges = BigInt(adjustment.taxMinor) + BigInt(adjustment.serviceMinor) + BigInt(adjustment.tipMinor);
  const extra = charges - BigInt(adjustment.discountMinor); // E

  if (extra < -itemsTotal) {
    throw financialError("DISCOUNT_TOO_LARGE", "The discount is larger than the items plus charges.", {
      itemsMinor: toSafeNumber(itemsTotal, "Items total"),
      chargesMinor: toSafeNumber(charges, "Charges"),
      discountMinor: adjustment.discountMinor,
    });
  }

  const expected = itemsTotal + extra;
  if (expected !== BigInt(amountMinor)) {
    throw financialError(
      "ITEMIZED_TOTAL_MISMATCH",
      "Items plus tax, service and tip, minus discount, must equal the expense total.",
      {
        expectedMinor: amountMinor,
        actualMinor: toSafeNumber(expected, "Itemized total"),
        differenceMinor: toSafeNumber(expected - BigInt(amountMinor), "Difference"),
        itemsMinor: toSafeNumber(itemsTotal, "Items total"),
        adjustmentMinor: toSafeNumber(extra, "Adjustment"),
      }
    );
  }

  const memberIds = [...subtotals.keys()];
  const subtotalValues = memberIds.map((memberId) => toSafeNumber(subtotals.get(memberId), "Subtotal"));
  const magnitude = extra < 0n ? -extra : extra;
  const portions =
    magnitude === 0n
      ? memberIds.map(() => 0)
      : allocate(toSafeNumber(magnitude, "Adjustment"), subtotalValues, memberIds);
  const sign = extra < 0n ? -1 : 1;

  const members = memberIds.map((memberId, i) => {
    const adjustmentMinor = sign * portions[i];
    return {
      memberId,
      subtotalMinor: subtotalValues[i],
      adjustmentMinor,
      shareMinor: subtotalValues[i] + adjustmentMinor,
    };
  });

  const result = finalizeShares(
    amountMinor,
    members.map((member) => ({ memberId: member.memberId, shareMinor: member.shareMinor, participating: true }))
  );
  result.details = {
    itemsMinor: toSafeNumber(itemsTotal, "Items total"),
    adjustmentMinor: toSafeNumber(extra, "Adjustment"),
    members,
  };
  return result;
};

const METHOD_IMPLEMENTATIONS = Object.freeze({
  equal: splitEqual,
  exact: splitExact,
  percentage: splitPercentage,
  shares: splitShares,
  itemized: splitItemized,
});

/**
 * Computes the shares of one expense.
 *
 * @param {{ amountMinor: number, currency: string, splitMethod: string, splitInput: object }} input
 */
const computeSplit = ({ amountMinor, currency: currencyCode, splitMethod, splitInput }) => {
  const currency = requireEnabledCurrency(currencyCode);
  requireAmountMinor(amountMinor, currency, "amountMinor");
  if (typeof splitMethod !== "string" || !SPLIT_METHODS.includes(splitMethod)) {
    throw validationError("splitMethod", `splitMethod must be one of: ${SPLIT_METHODS.join(", ")}.`);
  }
  return METHOD_IMPLEMENTATIONS[splitMethod](amountMinor, splitInput, currency);
};

module.exports = {
  SPLIT_METHODS,
  computeSplit,
  splitEqual,
  splitExact,
  splitPercentage,
  splitShares,
  splitItemized,
};
