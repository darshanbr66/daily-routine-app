import dayjs from "dayjs";

import { formatMoney } from "./money.js";
import { nameIndex } from "./balanceView.js";

/**
 * Settlement presentation (UI/UX guidelines §3.5, §3.5a; Phase 5).
 * Pure: no React, no network, no money arithmetic — amounts come from the
 * server and are only formatted. The confirmer is always named, and no
 * text ever implies automatic confirmation, cancellation or expiry (C8).
 */

export const METHOD_OPTIONS = Object.freeze([
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI" },
  { value: "bank", label: "Bank" },
  { value: "other", label: "Other" },
]);
const METHOD_LABEL = Object.fromEntries(METHOD_OPTIONS.map((m) => [m.value, m.label]));

export const REASON_MIN = 3;
export const REASON_MAX = 300;
export const HISTORY_NOTE = "This will be recorded in the group history.";
export const REVERSAL_EXPLANATION = (other) => `${other} must agree before this is undone. Until then nothing changes.`;
export const PENDING_BALANCE_NOTE = (confirmer) => `Your balance updates when ${confirmer} confirms.`;

/** A reason for reject / cancel / reversal: 3–300 characters after trimming. */
export const reasonError = (text) => {
  const t = typeof text === "string" ? text.trim() : "";
  if (t.length < REASON_MIN) return `Enter at least ${REASON_MIN} characters.`;
  if (t.length > REASON_MAX) return `Use at most ${REASON_MAX} characters.`;
  return null;
};

const shown = (s) => s && !s.financialsHidden && Number.isSafeInteger(s.amountMinor);
const amountOf = (s) => (shown(s) ? formatMoney(s.amountMinor, s.currency) : null);
const day = (iso) => (iso ? dayjs(iso).format("D MMM") : "");

/**
 * One settlement as a list row: headline, state chip (tone + text) and the
 * amount (null while hidden).
 */
export const settlementRow = (s, group) => {
  const label = nameIndex(group); // "You" for the viewer
  const from = label(s.fromMemberId);
  const to = label(s.toMemberId);
  const confirmer = label(s.confirmerMemberId);
  const amount = amountOf(s);
  let headline;
  if (s.kind === "waiver") headline = `${to} forgave ${from === "You" ? "you" : from}`;
  else if (s.kind === "reversal") headline = `Request to undo a payment · ${to === "You" ? "you" : to} and ${from === "You" ? "you" : from}`;
  else headline = `${from} paid ${to === "You" ? "you" : to}`;
  const chip = stateChip(s, confirmer, label);
  return {
    key: s.id,
    headline,
    amount,
    struck: s.status === "rejected" || s.status === "cancelled",
    method: s.kind === "payment" ? METHOD_LABEL[s.method] || null : null,
    chip,
    aria: `${headline}${amount ? `, ${amount}` : ""}. ${chip.text}`,
  };
};

/** Chip per state (§3.5a). Never a countdown. */
export const stateChip = (s, confirmer, label = (id) => id) => {
  switch (s.status) {
    case "pending":
      return {
        tone: "pending",
        text: confirmer === "You" ? "Waiting for you to confirm" : `Waiting for ${confirmer} to confirm`,
        since: `pending since ${day(s.createdAt)}`,
      };
    case "confirmed":
      return { tone: "confirmed", text: confirmer === "You" ? "Confirmed by you" : `Confirmed by ${confirmer}`, since: day(s.statusChangedAt) };
    case "rejected":
      return { tone: "closed", text: confirmer === "You" ? "Rejected by you" : `Rejected by ${confirmer}`, since: day(s.statusChangedAt) };
    case "cancelled":
      return { tone: "closed", text: "Cancelled", since: day(s.statusChangedAt), by: label };
    default:
      return { tone: "closed", text: s.status, since: "" };
  }
};

/**
 * Confirmer banner (§3.5a): the viewer's pending items to confirm, from
 * the balances response's `pendingSettlements`. Hidden responses yield [].
 */
export const confirmerPrompts = (pending, group, me, { currency, verified }) => {
  if (!verified || !Array.isArray(pending) || !me) return [];
  const name = nameIndex(group);
  return pending
    .filter((p) => String(p.confirmerMemberId) === String(me) && Number.isSafeInteger(p.amountMinor))
    .map((p) => {
      const amount = formatMoney(p.amountMinor, currency);
      let text;
      if (p.kind === "waiver") text = `${name(p.fromMemberId)} asks you to forgive ${amount}.`;
      else if (p.kind === "reversal") text = `${name(String(p.toMemberId) === String(me) ? p.fromMemberId : p.toMemberId)} asks to undo ${amount}.`;
      else text = `${name(p.fromMemberId)} says they paid you ${amount} — did you receive it?`;
      return { id: p.id, kind: p.kind, text, yes: p.kind === "payment" ? "Yes, received" : "Yes, agree" };
    });
};

/** Payment form defaults for a counterpart, from a suggested payment (full amount, editable). */
export const settleDefaults = (suggestion) => ({
  fromMemberId: suggestion ? suggestion.fromMemberId : "",
  toMemberId: suggestion ? suggestion.toMemberId : "",
  amountMinor: suggestion && Number.isSafeInteger(suggestion.amountMinor) ? suggestion.amountMinor : null,
  method: "upi",
  reference: "",
});

/** Result screen copy (§3.5): honest about the pending state. */
export const resultText = (settlement, group, me) => {
  const name = nameIndex(group);
  const confirmer = name(settlement.confirmerMemberId);
  if (settlement.status === "confirmed") {
    const other = String(settlement.fromMemberId) === String(me) ? name(settlement.toMemberId) : name(settlement.fromMemberId);
    return { title: settlement.kind === "waiver" ? "Debt forgiven" : "Payment confirmed", body: `Recorded and confirmed with ${other}.` };
  }
  return {
    title: settlement.kind === "waiver" ? "Request sent" : "Payment recorded",
    body: `Waiting for ${confirmer} to confirm — balances will update then.`,
  };
};

/** Placeholder confirmer (C2): can't confirm until they join. */
export const placeholderNote = (settlement, group) =>
  settlement.status === "pending" && settlement.confirmerCanConfirm === false
    ? `${nameIndex(group)(settlement.confirmerMemberId)} isn't on Daily Routine yet — they need to join to confirm.`
    : null;

/** Dispute flag line for an expense (§11.6.3). */
export const disputeText = (dispute, group) => {
  if (!dispute) return null;
  const name = nameIndex(group);
  if (dispute.flagged) return { tone: "flagged", text: `Flagged by ${name(dispute.byMemberId)}: ${dispute.reason}` };
  if (dispute.resolvedAt) return { tone: "resolved", text: `Flag resolved by ${name(dispute.resolvedByMemberId)}: ${dispute.resolution}` };
  return null;
};

/** Remind button state (§3.5a): disabled for 24 h after each reminder and after 10. No countdowns. */
export const reminderState = (s, now = Date.now()) => {
  const r = (s && s.reminders) || { count: 0, lastSentAt: null };
  if (r.count >= 10) return { disabled: true, note: "No more reminders can be sent." };
  if (r.lastSentAt && now - new Date(r.lastSentAt).getTime() < 24 * 60 * 60 * 1000) return { disabled: true, note: "Reminder sent today." };
  return { disabled: false, note: r.count > 0 ? `Reminded ${r.count} ${r.count === 1 ? "time" : "times"}.` : null };
};
