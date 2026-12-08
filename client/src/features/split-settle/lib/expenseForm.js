/**
 * Add/edit-expense form ⇄ request bodies (API §3.4, §3.13a; ADR-011
 * revised). Pure and framework-free so it runs under `node --test`.
 *
 * The form keeps what the user typed (text). This module only PARSES text
 * into integers (lib/money.js) and arranges them into the request shape;
 * it never allocates, rounds, splits or nets. Every share, remainder and
 * per-person figure shown in the sheet comes from POST /split/preview,
 * and saving is recalculated by the server.
 */
import {
  formatMoney,
  formatPercentBps,
  formatShareUnits,
  minorToInput,
  parseMoney,
  parseOptionalMoney,
  parsePercentBps,
  parseShareUnits,
} from "./money.js";

export const DESCRIPTION_MAX = 120;
export const NOTES_MAX = 1000;

export const CATEGORIES = Object.freeze([
  { value: "food", label: "Food & drinks", icon: "🍽️" },
  { value: "groceries", label: "Groceries", icon: "🛒" },
  { value: "transport", label: "Transport", icon: "🚕" },
  { value: "fuel", label: "Fuel", icon: "⛽" },
  { value: "rent", label: "Rent", icon: "🏠" },
  { value: "utilities", label: "Utilities", icon: "💡" },
  { value: "shopping", label: "Shopping", icon: "🛍️" },
  { value: "entertainment", label: "Entertainment", icon: "🎬" },
  { value: "travel", label: "Travel", icon: "✈️" },
  { value: "stay", label: "Stay", icon: "🏨" },
  { value: "health", label: "Health", icon: "💊" },
  { value: "education", label: "Education", icon: "📚" },
  { value: "gifts", label: "Gifts", icon: "🎁" },
  { value: "household", label: "Household", icon: "🧺" },
  { value: "subscriptions", label: "Subscriptions", icon: "🔁" },
  { value: "other", label: "Other", icon: "🧾" },
]);

export const categoryOf = (value) => CATEGORIES.find((c) => c.value === value) || CATEGORIES[CATEGORIES.length - 1];

export const SPLIT_METHODS = Object.freeze([
  { value: "equal", label: "Equally" },
  { value: "exact", label: "Exact amounts" },
  { value: "percentage", label: "Percentages" },
  { value: "shares", label: "Shares" },
  { value: "itemized", label: "By item" },
]);

export const ADJUSTMENTS = Object.freeze([
  { key: "tax", field: "taxMinor", label: "Tax" },
  { key: "service", field: "serviceMinor", label: "Service charge" },
  { key: "tip", field: "tipMinor", label: "Tip" },
  { key: "discount", field: "discountMinor", label: "Discount" },
]);

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const clean = (value) => (typeof value === "string" ? value.replace(CONTROL_CHARS, "").trim() : "");

const pad2 = (n) => String(n).padStart(2, "0");

/** Today in the user's time zone as YYYY-MM-DD. */
export const todayLocal = (now = new Date()) => `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;

const emptyItem = () => ({ label: "", amount: "", consumers: [] });

/** A new form: the viewer paid, split equally between every active member. */
export const emptyForm = (group, now = new Date()) => {
  const active = group.members.filter((m) => m.status === "active").map((m) => m.id);
  const me = group.me.memberId;
  return {
    description: "",
    amount: "",
    expenseDate: todayLocal(now),
    category: "other",
    notes: "",
    payerMode: "single", // single | equal | amounts
    payerId: me,
    payerIds: [me],
    payerAmounts: {},
    method: "equal",
    participants: active,
    exact: {},
    percent: {},
    shares: Object.fromEntries(active.map((id) => [id, "1"])),
    items: [emptyItem()],
    adjustments: { tax: "", service: "", tip: "", discount: "" },
    reason: "",
  };
};

/** An existing expense → form text (edit sheet). */
export const formFromExpense = (expense, group) => {
  const form = { ...emptyForm(group), reason: "" };
  const currency = expense.currency;
  const input = expense.splitInput || {};
  form.description = expense.description;
  form.amount = minorToInput(expense.amountMinor, currency);
  form.expenseDate = expense.expenseDate;
  form.category = expense.category;
  form.notes = expense.notes || "";
  if (expense.payers.length === 1) {
    form.payerMode = "single";
    form.payerId = expense.payers[0].memberId;
  } else {
    form.payerMode = "amounts";
    form.payerAmounts = Object.fromEntries(expense.payers.map((p) => [p.memberId, minorToInput(p.paidMinor, currency)]));
    form.payerIds = expense.payers.map((p) => p.memberId);
  }
  form.method = expense.splitMethod;
  if (expense.splitMethod === "equal") form.participants = [...input.participants];
  if (expense.splitMethod === "exact") {
    form.exact = Object.fromEntries(input.exact.map((e) => [e.memberId, minorToInput(e.amountMinor, currency)]));
  }
  if (expense.splitMethod === "percentage") {
    form.percent = Object.fromEntries(input.percent.map((e) => [e.memberId, formatPercentBps(e.bps).replace(/%$/, "")]));
  }
  if (expense.splitMethod === "shares") {
    form.shares = Object.fromEntries(input.shares.map((e) => [e.memberId, formatShareUnits(e.shareUnits)]));
  }
  if (expense.splitMethod === "itemized") {
    form.items = input.items.map((item) => ({
      label: item.label,
      amount: minorToInput(item.amountMinor, currency),
      consumers: item.consumers.map((c) => c.memberId),
    }));
    const adj = input.adjustments || {};
    form.adjustments = Object.fromEntries(
      ADJUSTMENTS.map((a) => [a.key, adj[a.field] ? minorToInput(adj[a.field], currency) : ""])
    );
  }
  return form;
};

/**
 * Money part of the form → { ok, errors, body } where body is
 * { amountMinor, payers | payersEqually, splitMethod, splitInput }.
 * `errors` maps a field path to a message (parse errors only; totals are
 * checked by the server engine via the preview).
 */
export const buildMoneyBody = (form, currency = "INR") => {
  const errors = {};
  const money = (text, field, { optional = false } = {}) => {
    const result = optional ? parseOptionalMoney(text, currency) : parseMoney(text, currency);
    if (!result.ok) errors[field] = result.message;
    return result.ok ? result.value : null;
  };

  const amountMinor = money(form.amount, "amount");
  const body = { amountMinor, splitMethod: form.method };

  if (form.payerMode === "single") {
    if (!form.payerId) errors.payers = "Choose who paid.";
    body.payers = [{ memberId: form.payerId, paidMinor: amountMinor }];
  } else if (form.payerMode === "equal") {
    if (form.payerIds.length === 0) errors.payers = "Choose at least one payer.";
    body.payersEqually = [...form.payerIds];
  } else {
    const payers = [];
    for (const memberId of form.payerIds) {
      const text = form.payerAmounts[memberId] || "";
      if (clean(text) === "") continue;
      const paidMinor = money(text, `payer.${memberId}`);
      payers.push({ memberId, paidMinor });
    }
    if (payers.length === 0) errors.payers = "Enter how much each payer paid.";
    body.payers = payers;
  }

  if (form.method === "equal") {
    if (form.participants.length === 0) errors.split = "Choose at least one person.";
    body.splitInput = { participants: [...form.participants] };
  } else if (form.method === "exact") {
    const exact = [];
    for (const [memberId, text] of Object.entries(form.exact)) {
      if (clean(text) === "" || /^0+(\.0*)?$/.test(clean(text))) continue; // not taking part
      exact.push({ memberId, amountMinor: money(text, `exact.${memberId}`) });
    }
    if (exact.length === 0) errors.split = "Enter at least one amount.";
    body.splitInput = { exact };
  } else if (form.method === "percentage") {
    const percent = [];
    for (const [memberId, text] of Object.entries(form.percent)) {
      if (clean(text) === "") continue;
      const result = parsePercentBps(text);
      if (!result.ok) errors[`percent.${memberId}`] = result.message;
      percent.push({ memberId, bps: result.ok ? result.value : null });
    }
    if (percent.length === 0) errors.split = "Enter at least one percentage.";
    body.splitInput = { percent };
  } else if (form.method === "shares") {
    const shares = [];
    for (const [memberId, text] of Object.entries(form.shares)) {
      if (clean(text) === "") continue;
      const result = parseShareUnits(text);
      if (!result.ok) errors[`shares.${memberId}`] = result.message;
      shares.push({ memberId, shareUnits: result.ok ? result.value : null });
    }
    if (shares.length === 0) errors.split = "Enter at least one share.";
    body.splitInput = { shares };
  } else if (form.method === "itemized") {
    const items = form.items.map((item, index) => {
      if (clean(item.label) === "") errors[`item.${index}.label`] = "Name the item.";
      if (item.consumers.length === 0) errors[`item.${index}.consumers`] = "Who had this?";
      return {
        label: clean(item.label),
        amountMinor: money(item.amount, `item.${index}.amount`),
        consumers: item.consumers.map((memberId) => ({ memberId })),
      };
    });
    if (items.length === 0) errors.split = "Add at least one item.";
    const adjustments = {};
    for (const a of ADJUSTMENTS) {
      const value = money(form.adjustments[a.key] || "", `adjustment.${a.key}`, { optional: true });
      if (value) adjustments[a.field] = value;
    }
    body.splitInput = { items, adjustments };
  } else {
    errors.split = "Choose how to split.";
  }

  return { ok: Object.keys(errors).length === 0, errors, body };
};

/** Descriptive fields → errors (server repeats every check). */
export const validateDetails = (form) => {
  const errors = {};
  const description = clean(form.description);
  if (description === "") errors.description = "Add a short description.";
  else if (description.length > DESCRIPTION_MAX) errors.description = `At most ${DESCRIPTION_MAX} characters.`;
  if (clean(form.notes).length > NOTES_MAX) errors.notes = `At most ${NOTES_MAX} characters.`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.expenseDate || "")) errors.expenseDate = "Choose a date.";
  if (clean(form.reason || "").length > 200) errors.reason = "At most 200 characters.";
  return errors;
};

/**
 * The complete create/edit body. Never contains preview results:
 * the server recalculates (clientShares is optional and not sent).
 */
export const buildExpenseBody = (form, currency, { version, confirmDuplicate = false } = {}) => {
  const moneyPart = buildMoneyBody(form, currency);
  const errors = { ...validateDetails(form), ...moneyPart.errors };
  const body = {
    description: clean(form.description),
    category: form.category,
    expenseDate: form.expenseDate,
    notes: clean(form.notes),
    currency,
    ...moneyPart.body,
  };
  if (version !== undefined) {
    body.version = version;
    if (clean(form.reason)) body.reason = clean(form.reason);
  } else if (confirmDuplicate) {
    body.confirmDuplicate = true;
  }
  return { ok: Object.keys(errors).length === 0, errors, body };
};

/** Engine refusal from the preview → one sentence for the summary ("₹12.00 left to assign"). */
export const previewProblem = (error, currency = "INR") => {
  if (!error) return null;
  const data = (error.response && error.response.data) || {};
  const details = data.details || {};
  const signed = (difference, format) =>
    difference < 0 ? `${format(-difference)} left to assign` : `${format(difference)} too much`;
  switch (data.code) {
    case "SPLIT_TOTAL_MISMATCH":
    case "ITEMIZED_TOTAL_MISMATCH":
      return `${signed(details.differenceMinor, (m) => formatMoney(m, currency))} — the split must equal the total.`;
    case "PAYER_TOTAL_MISMATCH":
      return `Paid amounts: ${signed(details.differenceMinor, (m) => formatMoney(m, currency))}.`;
    case "PERCENT_TOTAL_MISMATCH":
      return `${signed(details.differenceBps, formatPercentBps)} — percentages must add up to 100%.`;
    default:
      return data.message || null;
  }
};

/**
 * The header's balance line from the group view's `me`. A figure is shown
 * ONLY when the server verified it against the ledger (balanceStatus
 * "verified"); anything else — unverified, missing, not an integer —
 * shows that balances are being checked, never a number.
 */
export const headerBalance = (me, currency = "INR") => {
  if (!me || me.balanceStatus !== "verified" || !Number.isSafeInteger(me.balanceMinor)) {
    return { tone: "verifying", text: "Balances are being verified" };
  }
  return balanceSentence(me.balanceMinor, currency);
};

/** "You are owed ₹…", "You owe ₹…" or "All settled up". */
export const balanceSentence = (minor, currency = "INR") => {
  if (!Number.isSafeInteger(minor) || minor === 0) return { tone: "settled", text: "All settled up" };
  if (minor > 0) return { tone: "owed", text: `You are owed ${formatMoney(minor, currency)}` };
  return { tone: "owe", text: `You owe ${formatMoney(-minor, currency)}` };
};
