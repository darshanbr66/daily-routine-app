/**
 * Payers and per-expense net effect (financial rules §4, §5.1).
 *
 *   payers: [{ memberId, paidMinor ≥ 1 }], 1–10 entries, unique,
 *           Σ paidMinor = amountMinor exactly (never adjusted)
 *   net_m = paid_m − share_m        N-1: Σ net_m = 0
 *
 * Sign convention: positive = the group owes this member;
 * negative = this member owes the group.
 */
const { financialError, invariantError } = require("../../../utils/split/SplitError");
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
  sumBig,
  toSafeNumber,
  compareMemberIds,
} = require("./validate");

/** Validates payers against the expense amount; returns a normalized copy. */
const validatePayers = (payers, amountMinor, currencyCode) => {
  const currency = requireEnabledCurrency(currencyCode);
  requireAmountMinor(amountMinor, currency, "amountMinor");
  requireArray(payers, "payers", { min: 1, max: LIMITS.MAX_PAYERS });

  const normalized = payers.map((payer, index) => {
    const field = `payers[${index}]`;
    requireObject(payer, field);
    requireKeys(payer, field, ["memberId", "paidMinor"]);
    return {
      memberId: requireMemberId(payer.memberId, `${field}.memberId`),
      paidMinor: requireAmountMinor(payer.paidMinor, currency, `${field}.paidMinor`),
    };
  });
  requireUniqueMembers(normalized.map((payer) => payer.memberId), "payers");

  const actual = sumBig(normalized.map((payer) => payer.paidMinor));
  if (actual !== BigInt(amountMinor)) {
    throw financialError("PAYER_TOTAL_MISMATCH", "What people paid must add up exactly to the expense total.", {
      expectedMinor: amountMinor,
      actualMinor: toSafeNumber(actual, "Paid total"),
      differenceMinor: toSafeNumber(actual - BigInt(amountMinor), "Difference"),
    });
  }
  return normalized;
};

/**
 * "Split the payment equally between payers" (financial rules §4, PY-3):
 * allocate(amount, weight 1 each). Every selected payer must get at
 * least 1 minor unit, which holds exactly when amountMinor ≥ number of
 * payers. Otherwise the request is rejected with AMOUNT_TOO_SMALL_FOR_PAYERS;
 * a selected payer is never dropped.
 *
 * Returns { payers, warnings } — `warnings` is always empty today and is
 * kept so the result shape stays stable.
 */
const splitPaymentEqually = (amountMinor, memberIds, currencyCode) => {
  const currency = requireEnabledCurrency(currencyCode);
  requireAmountMinor(amountMinor, currency, "amountMinor");
  requireArray(memberIds, "payerIds", { min: 1, max: LIMITS.MAX_PAYERS });
  memberIds.forEach((id, index) => requireMemberId(id, `payerIds[${index}]`));
  requireUniqueMembers(memberIds, "payerIds");

  if (amountMinor < memberIds.length) {
    throw financialError(
      "AMOUNT_TOO_SMALL_FOR_PAYERS",
      "The amount is too small to give every selected payer at least one paisa. " +
        "Select fewer payers or enter each payer's amount.",
      { amountMinor, payerCount: memberIds.length, minimumAmountMinor: memberIds.length }
    );
  }

  const amounts = allocate(amountMinor, memberIds.map(() => 1), memberIds);
  const payers = memberIds.map((memberId, i) => ({ memberId, paidMinor: amounts[i] }));
  if (payers.some((payer) => payer.paidMinor < 1)) {
    throw invariantError("A selected payer received less than one minor unit.");
  }
  return { payers, warnings: [] };
};

/**
 * Net effect of one expense per member, sorted by member id.
 * Inputs must already be validated (validatePayers / computeSplit).
 */
const computeNets = (payers, shares) => {
  const byMember = new Map();
  const entry = (memberId) => {
    if (!byMember.has(memberId)) byMember.set(memberId, { memberId, paidMinor: 0, shareMinor: 0 });
    return byMember.get(memberId);
  };
  for (const payer of payers) entry(payer.memberId).paidMinor += payer.paidMinor;
  for (const share of shares) entry(share.memberId).shareMinor += share.shareMinor;

  const nets = [...byMember.values()]
    .sort((a, b) => compareMemberIds(a.memberId, b.memberId))
    .map((row) => ({ ...row, netMinor: row.paidMinor - row.shareMinor }));

  if (sumBig(nets.map((row) => row.netMinor)) !== 0n) {
    throw invariantError("Net amounts of an expense do not add up to zero (N-1).");
  }
  return nets;
};

module.exports = {
  validatePayers,
  splitPaymentEqually,
  computeNets,
};
