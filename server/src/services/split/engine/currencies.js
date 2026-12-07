/**
 * Currency registry (financial rules §1.5, ADR-012).
 *
 * The registry is the only place that knows exponents, symbols and
 * limits. Enabling a currency means adding or enabling an entry here,
 * plus tests for its exponent; the engine itself never changes.
 *
 * v1 enables INR only.
 */
const { financialError } = require("../../../utils/split/SplitError");

const CURRENCIES = Object.freeze({
  INR: Object.freeze({
    code: "INR",
    exponent: 2,
    symbol: "₹",
    locale: "en-IN",
    maxMinor: 1_000_000_000, // ₹1 crore per expense (R-5)
    enabled: true,
  }),

  // Disabled entries: they exist only so tests prove that parsing,
  // formatting and allocation work for other exponents (testing
  // strategy §2.1). Their limits are provisional and must be reviewed
  // before either is enabled.
  JPY: Object.freeze({
    code: "JPY",
    exponent: 0,
    symbol: "¥",
    locale: "en-US",
    maxMinor: 100_000_000,
    enabled: false,
  }),
  KWD: Object.freeze({
    code: "KWD",
    exponent: 3,
    symbol: "KD",
    locale: "en-US",
    maxMinor: 1_000_000_000,
    enabled: false,
  }),
});

// Registry self-check at load time: a bad entry is a programming error.
for (const [code, currency] of Object.entries(CURRENCIES)) {
  const valid =
    currency.code === code &&
    /^[A-Z]{3}$/.test(code) &&
    Number.isInteger(currency.exponent) &&
    currency.exponent >= 0 &&
    currency.exponent <= 4 &&
    typeof currency.symbol === "string" &&
    currency.symbol.length > 0 &&
    !/[\d.,\s]/.test(currency.symbol) &&
    Number.isSafeInteger(currency.maxMinor) &&
    currency.maxMinor >= 1 &&
    typeof currency.enabled === "boolean";
  if (!valid) throw new Error(`Invalid currency registry entry: ${code}`);
}

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/** Any registered currency (enabled or not); for parsing and formatting. */
const getCurrency = (code) => {
  if (typeof code !== "string" || !hasOwn(CURRENCIES, code)) {
    throw financialError("CURRENCY_NOT_ENABLED", "This currency isn't supported.", {
      currency: typeof code === "string" ? code.slice(0, 8) : null,
    });
  }
  return CURRENCIES[code];
};

/** A currency that may be used for expenses (financial rules §8). */
const requireEnabledCurrency = (code) => {
  const currency = getCurrency(code);
  if (!currency.enabled) {
    throw financialError("CURRENCY_NOT_ENABLED", `${currency.code} isn't available yet.`, {
      currency: currency.code,
    });
  }
  return currency;
};

const listEnabledCurrencies = () =>
  Object.values(CURRENCIES)
    .filter((currency) => currency.enabled)
    .map((currency) => currency.code);

module.exports = {
  CURRENCIES,
  getCurrency,
  requireEnabledCurrency,
  listEnabledCurrencies,
};
