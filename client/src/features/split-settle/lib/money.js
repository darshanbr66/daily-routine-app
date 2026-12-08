/**
 * Money, share and percentage TEXT ⇄ INTEGERS for the Split & Settle UI
 * (financial rules §1.3, §1.4, §3.3, SH-2; ADR-011 revised).
 *
 * This is the ONLY money code in the client: it turns what the user types
 * into integers (minor units, share units, basis points) and integers back
 * into text. It never allocates, rounds, splits or nets — every split
 * figure comes from POST /split/preview (the server engine).
 *
 * It mirrors server/src/services/split/engine/money.js exactly; a
 * differential test (money.test.js) checks both over a generated corpus.
 * Text is never converted to a floating-point number.
 *
 * Parsers return { ok: true, value } or { ok: false, code, message }.
 */
const MAX_INPUT_LENGTH = 40;
const MONEY_WHOLE_DIGITS = 12;
const MAX_SHARE_UNITS = 100_000;
const BPS_TOTAL = 10_000;

/** Enabled currencies (mirror of the server registry; INR only in v1). */
export const CURRENCIES = Object.freeze({
  INR: Object.freeze({ code: "INR", exponent: 2, symbol: "₹", locale: "en-IN", maxMinor: 1_000_000_000 }),
});

const currencyOf = (code) => {
  const currency = CURRENCIES[code];
  if (!currency) throw new Error(`Unsupported currency ${code}`);
  return currency;
};

const patterns = new Map();
const decimalPattern = (exponent, wholeDigits) => {
  const key = `${exponent}:${wholeDigits}`;
  if (!patterns.has(key)) {
    const fraction = exponent > 0 ? `(?:\\.(\\d{1,${exponent}}))?` : "";
    patterns.set(key, new RegExp(`^(0|[1-9]\\d{0,${wholeDigits - 1}})${fraction}$`));
  }
  return patterns.get(key);
};

/** "123.4" (exponent 2) → 12340n, or null when the text isn't a strict decimal. */
const decimalToUnits = (text, exponent, wholeDigits) => {
  const match = decimalPattern(exponent, wholeDigits).exec(text);
  if (!match) return null;
  const whole = BigInt(match[1]);
  const fraction = exponent > 0 ? BigInt((match[2] || "").padEnd(exponent, "0") || "0") : 0n;
  return whole * 10n ** BigInt(exponent) + fraction;
};

const unitsToDecimal = (units, exponent) => {
  const scale = 10n ** BigInt(exponent);
  const whole = units / scale;
  const fraction = (units % scale).toString().padStart(exponent, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
};

const exampleAmount = (exponent) => (exponent === 0 ? "1250" : `12.${"5".padEnd(exponent, "0")}`);

const fail = (code, message) => ({ ok: false, code, message });

const groupers = new Map();
const groupDigits = (whole, locale) => {
  if (!groupers.has(locale)) groupers.set(locale, new Intl.NumberFormat(locale, { useGrouping: true }));
  return groupers.get(locale).format(whole);
};

/** 12345678 → "₹1,23,456.78"; −50 → "−₹0.50" (U+2212). */
export const formatMoney = (minor, currencyCode = "INR") => {
  const currency = currencyOf(currencyCode);
  if (!Number.isSafeInteger(minor)) return "—";
  const value = BigInt(minor);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const scale = 10n ** BigInt(currency.exponent);
  const whole = abs / scale;
  const fraction = (abs % scale).toString().padStart(currency.exponent, "0");
  return (negative ? "−" : "") + currency.symbol + groupDigits(whole, currency.locale) + (currency.exponent > 0 ? `.${fraction}` : "");
};

/** "₹1,23,456.78" → 12345678. Never rounds: "12.345" is refused. */
export const parseMoney = (input, currencyCode = "INR") => {
  const currency = currencyOf(currencyCode);
  const { exponent } = currency;
  const hint = `Enter an amount like ${exampleAmount(exponent)}${exponent > 0 ? `, with at most ${exponent} decimal places` : ", without decimals"}.`;
  if (typeof input !== "string" || input.length > MAX_INPUT_LENGTH) return fail("INVALID_AMOUNT", hint);
  let text = input.trim();
  if (text.startsWith(currency.symbol)) text = text.slice(currency.symbol.length);
  text = text.replace(/[\s,]/g, "");
  const minor = decimalToUnits(text, exponent, MONEY_WHOLE_DIGITS);
  if (minor === null) return fail("INVALID_AMOUNT", hint);
  if (minor < 1n || minor > BigInt(currency.maxMinor)) {
    return fail(
      "AMOUNT_OUT_OF_RANGE",
      `Enter an amount between ${formatMoney(1, currency.code)} and ${formatMoney(currency.maxMinor, currency.code)}.`
    );
  }
  return { ok: true, value: Number(minor) };
};

/** Like parseMoney but "0" / "" are allowed (tax, tip, discount fields). */
export const parseOptionalMoney = (input, currencyCode = "INR") => {
  const text = typeof input === "string" ? input.trim() : "";
  if (text === "" || /^0+(\.0*)?$/.test(text)) return { ok: true, value: 0 };
  return parseMoney(input, currencyCode);
};

/** "1.5" → 150 share units; "0" → 0 (not participating). */
export const parseShareUnits = (input) => {
  const hint = "Enter shares like 1, 1.5 or 0.25 (up to 2 decimal places, at most 1000).";
  if (typeof input !== "string" || input.length > MAX_INPUT_LENGTH) return fail("INVALID_SHARE_UNITS", hint);
  const units = decimalToUnits(input.trim(), 2, 4);
  if (units === null || units > BigInt(MAX_SHARE_UNITS)) return fail("INVALID_SHARE_UNITS", hint);
  return { ok: true, value: Number(units) };
};

/** "33.33" / "33.33%" → 3333 basis points; "0" → 0 (not participating). */
export const parsePercentBps = (input) => {
  const hint = "Enter a percentage between 0 and 100 with up to 2 decimal places.";
  if (typeof input !== "string" || input.length > MAX_INPUT_LENGTH) return fail("INVALID_PERCENT", hint);
  let text = input.trim();
  if (text.endsWith("%")) text = text.slice(0, -1).trim();
  const bps = decimalToUnits(text, 2, 3);
  if (bps === null || bps > BigInt(BPS_TOTAL)) return fail("INVALID_PERCENT", hint);
  return { ok: true, value: Number(bps) };
};

/** 150 → "1.5" */
export const formatShareUnits = (units) => (Number.isSafeInteger(units) && units >= 0 ? unitsToDecimal(BigInt(units), 2) : "—");

/** 3333 → "33.33%" */
export const formatPercentBps = (bps) => (Number.isSafeInteger(bps) && bps >= 0 ? `${unitsToDecimal(BigInt(bps), 2)}%` : "—");

/** Minor units → plain input text without symbol or grouping (for edit forms): 12340 → "123.40". */
export const minorToInput = (minor, currencyCode = "INR") => {
  const currency = currencyOf(currencyCode);
  if (!Number.isSafeInteger(minor) || minor < 0) return "";
  const scale = 10n ** BigInt(currency.exponent);
  const value = BigInt(minor);
  const fraction = (value % scale).toString().padStart(currency.exponent, "0");
  return currency.exponent > 0 ? `${value / scale}.${fraction}` : `${value / scale}`;
};
