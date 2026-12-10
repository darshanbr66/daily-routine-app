import dayjs from "dayjs";

import { formatMoney } from "./money.js";

/**
 * Activity rows (Phase 6.2): the server sends readable text with names;
 * this adds the readable diff and amounts (only when the server sent
 * them — null while the group's figures are hidden). Pure.
 */
const FIELD_LABELS = Object.freeze({
  description: "description",
  category: "category",
  expenseDate: "date",
  notes: "notes",
  amountMinor: "amount",
  payers: "who paid",
  splitMethod: "split method",
  splitInput: "split",
  shares: "shares",
  currency: "currency",
});

export const activityRow = (item) => {
  const shown = !item.financialsHidden;
  const amount = shown && Number.isSafeInteger(item.amountMinor) ? formatMoney(item.amountMinor, item.currency) : null;
  const before = shown && Number.isSafeInteger(item.fromAmountMinor) ? formatMoney(item.fromAmountMinor, item.currency) : null;
  const fields = (item.changedFields || []).map((f) => FIELD_LABELS[f] || f);
  let diff = null;
  if (before && amount && before !== amount) diff = `${before} → ${amount}`;
  else if (fields.length > 0) diff = `Changed ${fields.join(", ")}`;
  return {
    key: item.id,
    text: item.text,
    amount: diff && before ? null : amount,
    diff,
    when: dayjs(item.createdAt).format("D MMM, HH:mm"),
    group: item.groupName || null,
  };
};
