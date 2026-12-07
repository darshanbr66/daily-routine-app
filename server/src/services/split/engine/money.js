/**
 * Parsing and formatting of money, share and percentage text
 * (financial rules §1.3, §1.4, §3.3, SH-2).
 *
 * Everything is string- and BigInt-based. Text is never converted to a
 * floating-point number, and values are never rounded: input with too
 * many decimal places is rejected.
 */
const { financialError } = require("../../../utils/split/SplitError");
const { getCurrency } = require("./currencies");
const { LIMITS } = require("./validate");

/** Longest text accepted by the parsers (stops pathological input early). */
const MAX_INPUT_LENGTH = 40;

/** Whole-number digits allowed in money text (financial rules §1.3 step 2). */
const MONEY_WHOLE_DIGITS = 12;

const patternCache = new Map();

/**
 * ^(0|[1-9]\d{0,wholeDigits−1})(\.\d{1,exponent})?$
 * No sign, no exponent notation, no leading zeros, ≤ exponent decimals.
 */
const decimalPattern = (exponent, wholeDigits) => {
  const cacheKey = `${exponent}:${wholeDigits}`;
  if (!patternCache.has(cacheKey)) {
    const whole = `(0|[1-9]\\d{0,${wholeDigits - 1}})`;
    const fraction = exponent > 0 ? `(?:\\.(\\d{1,${exponent}}))?` : "";
    patternCache.set(cacheKey, new RegExp(`^${whole}${fraction}$`));
  }
  return patternCache.get(cacheKey);
};

/**
 * "123.4" with exponent 2 → 12340n. Returns null when the text doesn't
 * match the strict decimal format.
 *
 *   units = whole × 10^exponent + fraction padded to `exponent` digits
 */
const decimalToUnits = (text, exponent, wholeDigits) => {
  const match = decimalPattern(exponent, wholeDigits).exec(text);
  if (!match) return null;
  const whole = match[1];
  const fraction = (match[2] || "").padEnd(exponent, "0");
  return BigInt(whole) * 10n ** BigInt(exponent) + BigInt(fraction || "0");
};

/** 12340n with exponent 2 → "123.4" (trailing fraction zeros removed). */
const unitsToDecimal = (units, exponent) => {
  const scale = 10n ** BigInt(exponent);
  const whole = units / scale;
  if (exponent === 0) return whole.toString();
  const fraction = (units % scale).toString().padStart(exponent, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
};

const exampleAmount = (exponent) => (exponent === 0 ? "1250" : `12.${"5".padEnd(exponent, "0")}`);

/**
 * Parses user-entered money text into integer minor units.
 *
 *   parseMoney("₹1,23,456.78", "INR") → 12345678
 *   parseMoney("12.345", "INR")       → INVALID_AMOUNT (never rounded)
 *
 * Steps (financial rules §1.3): trim; remove a leading currency symbol,
 * spaces and "," (Indian or Western grouping); match the strict decimal
 * pattern; convert with BigInt; require 1 ≤ minor ≤ maxMinor.
 */
const parseMoney = (input, currencyCode = "INR") => {
  const currency = getCurrency(currencyCode);
  const { exponent } = currency;
  const formatHint = `Enter an amount like ${exampleAmount(exponent)}${
    exponent > 0 ? `, with at most ${exponent} decimal places` : ", without decimals"
  }.`;

  if (typeof input !== "string" || input.length > MAX_INPUT_LENGTH) {
    throw financialError("INVALID_AMOUNT", formatHint, { reason: "FORMAT" });
  }

  let text = input.trim();
  if (text.startsWith(currency.symbol)) text = text.slice(currency.symbol.length);
  text = text.replace(/[\s,]/g, "");

  const minor = decimalToUnits(text, exponent, MONEY_WHOLE_DIGITS);
  if (minor === null) {
    throw financialError("INVALID_AMOUNT", formatHint, { reason: "FORMAT" });
  }
  if (minor < 1n || minor > BigInt(currency.maxMinor)) {
    throw financialError(
      "AMOUNT_OUT_OF_RANGE",
      `Enter an amount between ${formatMoney(1, currency.code)} and ${formatMoney(currency.maxMinor, currency.code)}.`,
      { minMinor: 1, maxMinor: currency.maxMinor }
    );
  }
  return Number(minor);
};

const groupingFormatters = new Map();

/** Digit grouping of a whole number (BigInt) for a locale; integers only. */
const groupDigits = (whole, locale) => {
  if (!groupingFormatters.has(locale)) {
    groupingFormatters.set(locale, new Intl.NumberFormat(locale, { useGrouping: true }));
  }
  return groupingFormatters.get(locale).format(whole);
};

/**
 * Formats integer minor units for display (financial rules §1.4).
 *
 *   formatMoney(12345678, "INR") → "₹1,23,456.78"
 *   formatMoney(-50, "INR")      → "−₹0.50"   (U+2212 minus sign)
 *
 * whole = |minor| div 10^exponent and fraction = |minor| mod 10^exponent,
 * both with BigInt. Never divides a Number by 10^exponent.
 */
const formatMoney = (minor, currencyCode = "INR") => {
  const currency = getCurrency(currencyCode);
  if (!Number.isSafeInteger(minor)) {
    throw financialError("INVALID_AMOUNT", "Amounts must be whole numbers of minor units.", {
      field: "minor",
    });
  }
  const value = BigInt(minor);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const scale = 10n ** BigInt(currency.exponent);
  const whole = abs / scale;
  const fraction = (abs % scale).toString().padStart(currency.exponent, "0");

  return (
    (negative ? "−" : "") +
    currency.symbol +
    groupDigits(whole, currency.locale) +
    (currency.exponent > 0 ? `.${fraction}` : "")
  );
};

/**
 * Parses share text into integer share units (SH-1 … SH-3).
 *
 *   "1.5" → 150   "0.01" → 1   "1000" → 100000   "0" → 0 (not participating)
 *   "1.555", "-1", "1e2", "1000.01" → INVALID_SHARE_UNITS
 */
const parseShareUnits = (input) => {
  const hint = "Enter shares like 1, 1.5 or 0.25 (up to 2 decimal places, at most 1000).";
  if (typeof input !== "string" || input.length > MAX_INPUT_LENGTH) {
    throw financialError("INVALID_SHARE_UNITS", hint);
  }
  const units = decimalToUnits(input.trim(), 2, 4);
  if (units === null || units > BigInt(LIMITS.MAX_SHARE_UNITS)) {
    throw financialError("INVALID_SHARE_UNITS", hint, {
      minShareUnits: LIMITS.MIN_SHARE_UNITS,
      maxShareUnits: LIMITS.MAX_SHARE_UNITS,
    });
  }
  return Number(units);
};

/**
 * Parses percentage text into basis points (financial rules §3.3).
 *
 *   "33.33" → 3333   "33.33%" → 3333   "100" → 10000   "0" → 0 (not participating)
 *   "33.333", "100.01", "-5" → INVALID_PERCENT
 */
const parsePercentBps = (input) => {
  const hint = "Enter a percentage between 0 and 100 with up to 2 decimal places.";
  if (typeof input !== "string" || input.length > MAX_INPUT_LENGTH) {
    throw financialError("INVALID_PERCENT", hint);
  }
  let text = input.trim();
  if (text.endsWith("%")) text = text.slice(0, -1).trim();
  const bps = decimalToUnits(text, 2, 3);
  if (bps === null || bps > BigInt(LIMITS.BPS_TOTAL)) {
    throw financialError("INVALID_PERCENT", hint, { minBps: 0, maxBps: LIMITS.BPS_TOTAL });
  }
  return Number(bps);
};

/** 150 → "1.5" (display helper for share units). */
const formatShareUnits = (units) => {
  if (!Number.isSafeInteger(units) || units < 0) {
    throw financialError("INVALID_SHARE_UNITS", "Share units must be a whole number ≥ 0.");
  }
  return unitsToDecimal(BigInt(units), 2);
};

/** 3333 → "33.33%" (display helper for basis points). */
const formatPercentBps = (bps) => {
  if (!Number.isSafeInteger(bps) || bps < 0) {
    throw financialError("INVALID_PERCENT", "Basis points must be a whole number ≥ 0.");
  }
  return `${unitsToDecimal(BigInt(bps), 2)}%`;
};

module.exports = {
  parseMoney,
  formatMoney,
  parseShareUnits,
  parsePercentBps,
  formatShareUnits,
  formatPercentBps,
};
