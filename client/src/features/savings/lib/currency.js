/** The currencies the server accepts, the default first. */
export const CURRENCIES = [
  { code: "INR", name: "Indian rupee" },
  { code: "USD", name: "US dollar" },
  { code: "EUR", name: "Euro" },
  { code: "GBP", name: "British pound" },
  { code: "AED", name: "UAE dirham" },
  { code: "SAR", name: "Saudi riyal" },
  { code: "SGD", name: "Singapore dollar" },
  { code: "AUD", name: "Australian dollar" },
  { code: "CAD", name: "Canadian dollar" },
];

const formatters = Object.fromEntries(
  CURRENCIES.map(({ code }) => [
    code,
    new Intl.NumberFormat(code === "INR" ? "en-IN" : "en-US", {
      style: "currency",
      currency: code,
      // Savings are whole numbers
      maximumFractionDigits: 0,
    }),
  ])
);

/** 66795 → "₹66,795" or "$66,795": the same number, never converted. */
export const formatMoney = (amount, currency = "INR") =>
  formatters[currency].format(amount);
