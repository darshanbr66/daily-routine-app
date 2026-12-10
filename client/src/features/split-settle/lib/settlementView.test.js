/**
 * Phase 5.3 — settlement presentation helpers (UI/UX §3.5, §3.5a).
 * Names the confirmer, never implies automatic outcomes (C8), shows no
 * figure while hidden.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { confirmerPrompts, disputeText, reminderState, placeholderNote, reasonError, resultText, settleDefaults, settlementRow, stateChip } from "./settlementView.js";

const group = {
  me: { memberId: "a1" },
  members: [
    { id: "a1", displayName: "Asha", status: "active" },
    { id: "b2", displayName: "Bala", status: "active" },
    { id: "c3", displayName: "Chitra", status: "active" },
  ],
};
const s = (over = {}) => ({
  id: "s1",
  kind: "payment",
  status: "pending",
  fromMemberId: "b2",
  toMemberId: "a1",
  confirmerMemberId: "a1",
  confirmerCanConfirm: true,
  amountMinor: 40000,
  currency: "INR",
  method: "upi",
  createdAt: "2026-12-03T10:00:00.000Z",
  statusChangedAt: "2026-12-03T10:00:00.000Z",
  financialsHidden: false,
  ...over,
});

describe("settlement rows and chips", () => {
  test("pending payment to me: names me as confirmer; amount formatted; no countdown words", () => {
    const row = settlementRow(s(), group);
    assert.equal(row.headline, "Bala paid you");
    assert.equal(row.amount, "₹400.00");
    assert.equal(row.method, "UPI");
    assert.equal(row.chip.tone, "pending");
    assert.equal(row.chip.text, "Waiting for you to confirm");
    assert.match(row.chip.since, /^pending since 3 Dec$/);
    assert.doesNotMatch(JSON.stringify(row), /expire|auto|days left|will be confirmed/i);
  });

  test("other confirmer named; confirmed / rejected / cancelled; struck-through amounts", () => {
    const mine = settlementRow(s({ fromMemberId: "a1", toMemberId: "c3", confirmerMemberId: "c3" }), group);
    assert.equal(mine.headline, "You paid Chitra");
    assert.equal(mine.chip.text, "Waiting for Chitra to confirm");
    assert.equal(stateChip(s({ status: "confirmed" }), "Chitra").text, "Confirmed by Chitra");
    const rejected = settlementRow(s({ status: "rejected", confirmerMemberId: "b2" }), group);
    assert.equal(rejected.chip.text, "Rejected by Bala");
    assert.equal(rejected.struck, true);
    assert.equal(settlementRow(s({ status: "cancelled" }), group).struck, true);
  });

  test("waivers and reversals read naturally; hidden amounts never render", () => {
    assert.equal(settlementRow(s({ kind: "waiver" }), group).headline, "You forgave Bala");
    assert.equal(settlementRow(s({ kind: "waiver", fromMemberId: "a1", toMemberId: "b2" }), group).headline, "Bala forgave you");
    assert.match(settlementRow(s({ kind: "reversal" }), group).headline, /^Request to undo a payment/);
    const hidden = settlementRow(s({ amountMinor: null, financialsHidden: true }), group);
    assert.equal(hidden.amount, null);
    assert.doesNotMatch(hidden.aria, /₹/);
    assert.equal(settlementRow(s({ financialsHidden: true }), group).amount, null, "flag wins even if a figure slipped through");
  });
});

describe("confirmer banner, defaults, results", () => {
  test("only my pending items, only when verified", () => {
    const pending = [
      { id: "p1", kind: "payment", fromMemberId: "b2", toMemberId: "a1", confirmerMemberId: "a1", amountMinor: 40000 },
      { id: "p2", kind: "payment", fromMemberId: "a1", toMemberId: "c3", confirmerMemberId: "c3", amountMinor: 100 },
      { id: "p3", kind: "waiver", fromMemberId: "c3", toMemberId: "a1", confirmerMemberId: "a1", amountMinor: 500 },
    ];
    const prompts = confirmerPrompts(pending, group, "a1", { currency: "INR", verified: true });
    assert.deepEqual(prompts.map((p) => p.id), ["p1", "p3"]);
    assert.equal(prompts[0].text, "Bala says they paid you ₹400.00 — did you receive it?");
    assert.equal(prompts[0].yes, "Yes, received");
    assert.equal(prompts[1].text, "Chitra asks you to forgive ₹5.00.");
    assert.deepEqual(confirmerPrompts(pending, group, "a1", { currency: "INR", verified: false }), []);
  });

  test("defaults from a suggestion; honest pending result", () => {
    assert.deepEqual(settleDefaults({ fromMemberId: "a1", toMemberId: "b2", amountMinor: 1234 }), { fromMemberId: "a1", toMemberId: "b2", amountMinor: 1234, method: "upi", reference: "" });
    assert.equal(settleDefaults(null).amountMinor, null);
    assert.equal(resultText(s({ fromMemberId: "a1", toMemberId: "b2", confirmerMemberId: "b2" }), group, "a1").body, "Waiting for Bala to confirm — balances will update then.");
    assert.equal(resultText(s({ status: "confirmed" }), group, "a1").title, "Payment confirmed");
  });

  test("reasons, placeholder confirmer, dispute text", () => {
    assert.ok(reasonError("no"));
    assert.ok(reasonError("x".repeat(301)));
    assert.equal(reasonError("  Wrong amount  "), null);
    assert.match(placeholderNote(s({ confirmerCanConfirm: false, confirmerMemberId: "c3" }), group), /^Chitra isn't on Daily Routine yet/);
    assert.equal(placeholderNote(s(), group), null);
    assert.equal(disputeText({ flagged: true, byMemberId: "b2", reason: "Duplicate" }, group).text, "Flagged by Bala: Duplicate");
    assert.equal(disputeText({ flagged: false, resolvedAt: "x", resolvedByMemberId: "a1", resolution: "Checked" }, group).text, "Flag resolved by You: Checked");
    assert.equal(disputeText(null, group), null);
  });
});

describe("reminders", () => {
  test("24 h gap and 10-reminder cap; no countdown text", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    assert.deepEqual(reminderState({ reminders: { count: 0, lastSentAt: null } }, now), { disabled: false, note: null });
    assert.deepEqual(reminderState({ reminders: { count: 1, lastSentAt: "2026-12-10T08:00:00Z" } }, now), { disabled: true, note: "Reminder sent today." });
    assert.equal(reminderState({ reminders: { count: 2, lastSentAt: "2026-12-08T08:00:00Z" } }, now).note, "Reminded 2 times.");
    assert.equal(reminderState({ reminders: { count: 10, lastSentAt: "2026-12-01T08:00:00Z" } }, now).disabled, true);
    assert.doesNotMatch(JSON.stringify(reminderState({ reminders: { count: 1, lastSentAt: "2026-12-10T08:00:00Z" } }, now)), /hour|left|until/i);
  });
});

describe("activity rows", async () => {
  const { activityRow } = await import("./activityView.js");
  test("amounts only when visible; readable diffs", () => {
    const base = { id: "x", text: "Asha edited “Dinner”", currency: "INR", createdAt: "2026-12-03T10:00:00.000Z", financialsHidden: false };
    assert.equal(activityRow({ ...base, amountMinor: 3300, fromAmountMinor: 3000, changedFields: ["amountMinor"] }).diff, "₹30.00 → ₹33.00");
    assert.equal(activityRow({ ...base, amountMinor: 3000, fromAmountMinor: null, changedFields: ["notes", "expenseDate"] }).diff, "Changed notes, date");
    const hidden = activityRow({ ...base, amountMinor: 3300, fromAmountMinor: 3000, financialsHidden: true, changedFields: ["amountMinor"] });
    assert.equal(hidden.amount, null);
    assert.doesNotMatch(JSON.stringify(hidden), /₹/);
  });
});
