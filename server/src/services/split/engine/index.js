/**
 * Split & Settle financial calculation engine — public entry point.
 *
 * PURE: no Express, MongoDB, React, clock, environment or randomness.
 * Same input → same output, always. Money is integer minor units; any
 * intermediate product that can exceed 2^53 uses BigInt. See README.md in
 * this folder and docs/split-settle/split-settle-financial-rules.md.
 */
const { financialError, validationError } = require("../../../utils/split/SplitError");
const { CURRENCIES, getCurrency, requireEnabledCurrency, listEnabledCurrencies } = require("./currencies");
const money = require("./money");
const { allocate } = require("./allocate");
const splitMethods = require("./splitMethods");
const payers = require("./payers");
const netting = require("./netting");
const simplification = require("./simplify");
const {
  LIMITS,
  requireObject,
  requireKeys,
  requireArray,
  requireMemberId,
  requireAmountMinor,
} = require("./validate");

/**
 * Computes a complete expense: shares, validated payers and per-member
 * nets (the data the preview endpoint and expense writes will need).
 *
 * @param {{ amountMinor, currency, payers, splitMethod, splitInput }} input
 * @returns {{ currency, amountMinor, splitMethod, payers, shares, nets, warnings, details }}
 */
const computeExpense = (input) => {
  requireObject(input, "expense");
  requireKeys(input, "expense", ["amountMinor", "currency", "payers", "splitMethod", "splitInput"]);
  const currency = requireEnabledCurrency(input.currency);
  const amountMinor = requireAmountMinor(input.amountMinor, currency, "amountMinor");

  const split = splitMethods.computeSplit({
    amountMinor,
    currency: currency.code,
    splitMethod: input.splitMethod,
    splitInput: input.splitInput,
  });
  const validPayers = payers.validatePayers(input.payers, amountMinor, currency.code);
  const nets = payers.computeNets(validPayers, split.shares);

  const warnings = [...split.warnings];
  if (
    split.shares.length === 1 &&
    validPayers.length === 1 &&
    split.shares[0].memberId === validPayers[0].memberId
  ) {
    warnings.push({
      code: "ONLY_PAYER_PARTICIPATES",
      message: "Only the person who paid takes part, so nobody owes anything. Consider a personal expense.",
      memberIds: [validPayers[0].memberId],
    });
  }

  return {
    currency: currency.code,
    amountMinor,
    splitMethod: input.splitMethod,
    payers: validPayers,
    shares: split.shares,
    nets,
    warnings,
    details: split.details || null,
  };
};

/**
 * The server never trusts client-computed shares: they must equal the
 * engine's result exactly (financial rules §8 SPLIT_RECALCULATION_MISMATCH).
 * A missing member and a 0 entry are both treated as 0.
 */
const assertClientSharesMatch = (serverShares, clientShares) => {
  requireArray(clientShares, "clientShares", { max: LIMITS.MAX_PARTICIPANTS });
  const client = new Map();
  clientShares.forEach((entry, index) => {
    const field = `clientShares[${index}]`;
    requireObject(entry, field);
    requireKeys(entry, field, ["memberId", "shareMinor"]);
    const memberId = requireMemberId(entry.memberId, `${field}.memberId`);
    if (!Number.isSafeInteger(entry.shareMinor) || entry.shareMinor < 0) {
      throw validationError(`${field}.shareMinor`, "shareMinor must be a whole number ≥ 0.");
    }
    if (client.has(memberId)) {
      throw financialError("DUPLICATE_MEMBER", "The same person appears more than once in clientShares.", {
        field: "clientShares",
        memberId,
      });
    }
    client.set(memberId, entry.shareMinor);
  });

  const server = new Map(serverShares.map((share) => [share.memberId, share.shareMinor]));
  const differences = [];
  for (const memberId of new Set([...server.keys(), ...client.keys()])) {
    const expectedMinor = server.get(memberId) || 0;
    const clientMinor = client.get(memberId) || 0;
    if (expectedMinor !== clientMinor) differences.push({ memberId, expectedMinor, clientMinor });
  }
  if (differences.length > 0) {
    throw financialError(
      "SPLIT_RECALCULATION_MISMATCH",
      "The shares changed when they were recalculated. Review the split and try again.",
      { shares: serverShares, differences }
    );
  }
  return true;
};

module.exports = {
  // registry
  CURRENCIES,
  getCurrency,
  requireEnabledCurrency,
  listEnabledCurrencies,
  LIMITS,
  // text ⇄ integers
  parseMoney: money.parseMoney,
  formatMoney: money.formatMoney,
  parseShareUnits: money.parseShareUnits,
  parsePercentBps: money.parsePercentBps,
  formatShareUnits: money.formatShareUnits,
  formatPercentBps: money.formatPercentBps,
  // rounding
  allocate,
  // splits
  SPLIT_METHODS: splitMethods.SPLIT_METHODS,
  computeSplit: splitMethods.computeSplit,
  // payers
  validatePayers: payers.validatePayers,
  splitPaymentEqually: payers.splitPaymentEqually,
  computeNets: payers.computeNets,
  // ledger entries (financial rules §5.2, §10)
  computeEdges: netting.computeEdges,
  entryFromNets: netting.entryFromNets,
  negateEntry: netting.negateEntry,
  assertEdgesMatchPostings: netting.assertEdgesMatchPostings,
  // balances views (financial rules §5.4, §6)
  simplify: simplification.simplify,
  nettedPairs: simplification.nettedPairs,
  // whole expense
  computeExpense,
  assertClientSharesMatch,
};
