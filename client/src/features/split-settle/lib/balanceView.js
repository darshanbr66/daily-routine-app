/**
 * Balances tab and member sheet text (phase-4 plan §9.2–9.4; UI/UX
 * guidelines). Pure helpers: sentences, labels, aria text and bar sizes.
 *
 * The client performs NO money arithmetic: every figure shown is one the
 * server sent in a "verified" response. The only computation here is the
 * relative length of a display bar, done in exact integers (BigInt per
 * mille) and never shown as an amount. A figure is rendered only when the
 * response that holds it says `balanceStatus: "verified"` (§9.4).
 */
import { formatMoney } from "./money.js";
import { VERIFIED, VERIFYING_TEXT } from "./balances.js";

/** Is this balances / member response allowed to show its figures? */
export const responseVerified = (response) =>
  Boolean(response) && response.balanceStatus === VERIFIED && !(response.financialLock && response.financialLock.locked === true);

/** A member's display name by id ("You" for the viewer), or a neutral fallback. */
export const nameIndex = (group) => {
  const names = new Map();
  for (const m of (group && group.members) || []) names.set(String(m.id), m.displayName);
  const meId = group && group.me && group.me.memberId ? String(group.me.memberId) : null;
  return (id, { you = true } = {}) => {
    if (you && meId && String(id) === meId) return "You";
    return names.get(String(id)) || "Former member";
  };
};

/**
 * Third-person sentence for a member row: "owes ₹450.00", "is owed
 * ₹900.00", "is settled up"; second person for the viewer ("You owe …").
 * A missing figure never renders a number.
 */
export const memberSentence = (minor, currency = "INR", { you = false } = {}) => {
  if (!Number.isSafeInteger(minor)) return { tone: "verifying", text: VERIFYING_TEXT };
  if (minor === 0) return { tone: "settled", text: you ? "You are all settled up" : "is settled up" };
  if (minor > 0) return { tone: "owed", text: `${you ? "You are owed" : "is owed"} ${formatMoney(minor, currency)}` };
  return { tone: "owe", text: `${you ? "You owe" : "owes"} ${formatMoney(-minor, currency)}` };
};

/** "Your position" card (§9.2.1). */
export const positionText = (minor, currency = "INR") => {
  if (!Number.isSafeInteger(minor)) return { tone: "verifying", text: VERIFYING_TEXT };
  if (minor === 0) return { tone: "settled", text: "All settled up" };
  if (minor > 0) return { tone: "owed", text: `You are owed ${formatMoney(minor, currency)}` };
  return { tone: "owe", text: `You owe ${formatMoney(-minor, currency)}` };
};

/** Reconciliation chip (§9.2.1): "✓ Verified" / "Checking…" / "Under review". */
export const reconciliationChip = (response) => {
  if (!response) return { tone: "checking", label: "Checking…" };
  if (!responseVerified(response)) return { tone: "review", label: "Under review" };
  const state = response.reconciliation && response.reconciliation.state;
  if (state === "verified") return { tone: "verified", label: "✓ Verified" };
  if (state === "under_review") return { tone: "review", label: "Under review" };
  return { tone: "checking", label: "Checking…" };
};

/**
 * Relative bar length, 0…1000 (per mille of the largest absolute balance),
 * in exact integers. Display geometry only — never shown as an amount.
 */
export const barPermille = (minor, rows) => {
  if (!Number.isSafeInteger(minor) || minor === 0) return 0;
  let max = 0n;
  for (const row of rows || []) {
    if (!Number.isSafeInteger(row.balanceMinor)) continue;
    const abs = BigInt(Math.abs(row.balanceMinor));
    if (abs > max) max = abs;
  }
  if (max === 0n) return 0;
  const value = (BigInt(Math.abs(minor)) * 1000n) / max;
  return Number(value > 0n ? value : 1n); // a non-zero balance is always visible
};

/**
 * Member rows for "Where everyone stands": active first (largest owed →
 * largest owing, then name), former members separately. Figures are null
 * unless the response is verified.
 */
export const standingRows = (response, group) => {
  const verified = responseVerified(response);
  const name = nameIndex(group);
  const meId = group && group.me ? String(group.me.memberId) : null;
  const rows = ((response && response.balances) || []).map((row) => ({
    memberId: String(row.memberId),
    name: name(row.memberId, { you: false }),
    isMe: meId !== null && String(row.memberId) === meId,
    status: row.status,
    balanceMinor: verified && Number.isSafeInteger(row.balanceMinor) ? row.balanceMinor : null,
  }));
  const order = (a, b) => {
    if (a.balanceMinor !== b.balanceMinor && a.balanceMinor !== null && b.balanceMinor !== null) return b.balanceMinor - a.balanceMinor;
    return a.name.localeCompare(b.name);
  };
  return {
    active: rows.filter((r) => r.status === "active").sort(order),
    former: rows.filter((r) => r.status !== "active").sort(order),
  };
};

/** "Sam → Priya" plus the formatted amount; null figure when not verified. */
export const transferRow = (row, response, group) => {
  const name = nameIndex(group);
  const verified = responseVerified(response);
  const from = name(row.fromMemberId);
  const to = name(row.toMemberId);
  const amount = verified && Number.isSafeInteger(row.amountMinor) ? formatMoney(row.amountMinor, response.currency) : null;
  return {
    key: `${row.fromMemberId}>${row.toMemberId}`,
    from,
    to,
    amount,
    formerTag: row.involvesFormerMember === true,
    aria: amount ? `${from} ${from === "You" ? "pay" : "pays"} ${to} ${amount}` : `${from} to ${to}, amount hidden`,
  };
};

const KIND_TEXT = Object.freeze({
  expense: "Expense",
  expense_reversal: "Expense changed or removed",
  correction: "Balance correction",
  settlement: "Payment",
  settlement_reversal: "Payment reversed",
});

/** One ledger history row of the member sheet (§9.3). */
export const historyRow = (item, response) => {
  const verified = responseVerified(response);
  const currency = response && response.currency;
  const delta = verified && Number.isSafeInteger(item.deltaMinor) ? item.deltaMinor : null;
  const running = verified && Number.isSafeInteger(item.runningBalanceMinor) ? item.runningBalanceMinor : null;
  let deltaText = null;
  if (delta !== null) deltaText = delta === 0 ? formatMoney(0, currency) : `${delta > 0 ? "+" : "−"}${formatMoney(Math.abs(delta), currency)}`;
  return {
    key: String(item.sequence),
    title: item.description || KIND_TEXT[item.kind] || "Ledger entry",
    kindText: KIND_TEXT[item.kind] || "Ledger entry",
    deltaText,
    deltaTone: delta === null ? "hidden" : delta > 0 ? "owed" : delta < 0 ? "owe" : "settled",
    runningText: running === null ? null : formatMoney(running, currency),
    createdAt: item.createdAt,
  };
};

export const SUGGESTED_TITLE = "Suggested payments";
export const SUGGESTED_SUBTITLE = "A plan to settle up with as few payments as possible. No money has moved and nothing is recorded.";
export const PAIRWISE_EXPLANATION =
  "How the recorded expenses net out between each pair of people. These are not separate debts or payments; suggested payments combine them.";
export const STANDINGS_LABEL = "From recorded expenses";
export const RECORDED_PAYMENTS_TEXT = "Payments you record will appear here.";
