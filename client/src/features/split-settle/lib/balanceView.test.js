/**
 * Phase 4 Step 4.8 — balances tab and member sheet helpers (§9.2–9.4).
 * Sentences, chips, aria text, bar geometry; no figure from a response
 * that is not verified.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  barPermille,
  historyRow,
  memberSentence,
  nameIndex,
  positionText,
  reconciliationChip,
  responseVerified,
  standingRows,
  transferRow,
} from "./balanceView.js";

const group = {
  me: { memberId: "a1" },
  members: [
    { id: "a1", displayName: "Asha", status: "active" },
    { id: "b2", displayName: "Bala", status: "active" },
    { id: "c3", displayName: "Chitra", status: "left" },
  ],
};
const verified = (over = {}) => ({
  currency: "INR",
  balanceStatus: "verified",
  financialLock: { locked: false },
  reconciliation: { state: "verified" },
  balances: [
    { memberId: "a1", status: "active", balanceMinor: 125000 },
    { memberId: "b2", status: "active", balanceMinor: -45000 },
    { memberId: "c3", status: "left", balanceMinor: -80000 },
  ],
  ...over,
});
const locked = () => ({
  currency: "INR",
  balanceStatus: "locked",
  financialLock: { locked: true, reference: "R-7KQ2-M9XD" },
  balances: [{ memberId: "a1", status: "active", balanceMinor: null }],
});

describe("sentences", () => {
  test("member rows and the viewer's position", () => {
    assert.deepEqual(memberSentence(45000), { tone: "owed", text: "is owed ₹450.00" });
    assert.deepEqual(memberSentence(-45000), { tone: "owe", text: "owes ₹450.00" });
    assert.deepEqual(memberSentence(0), { tone: "settled", text: "is settled up" });
    assert.equal(memberSentence(-1, "INR", { you: true }).text, "You owe ₹0.01");
    assert.deepEqual(positionText(125000), { tone: "owed", text: "You are owed ₹1,250.00" });
    assert.deepEqual(positionText(-45000), { tone: "owe", text: "You owe ₹450.00" });
    assert.deepEqual(positionText(0), { tone: "settled", text: "All settled up" });
  });

  test("a missing figure never becomes a number", () => {
    for (const value of [null, undefined, NaN, 1.5, "100"]) { // money-ok: deliberate non-integer input proving it is rejected
      assert.equal(memberSentence(value).tone, "verifying");
      assert.equal(positionText(value).text, "Balances are being verified");
    }
  });
});

describe("verification gate (§9.4)", () => {
  test("only a verified, unlocked response shows figures", () => {
    assert.equal(responseVerified(verified()), true);
    assert.equal(responseVerified(locked()), false);
    assert.equal(responseVerified(verified({ balanceStatus: "unverified" })), false);
    assert.equal(responseVerified(verified({ financialLock: { locked: true } })), false);
    assert.equal(responseVerified(null), false);
  });

  test("standings: figures null unless verified; former members apart; sorted", () => {
    const rows = standingRows(verified(), group);
    assert.deepEqual(rows.active.map((r) => [r.name, r.balanceMinor, r.isMe]), [["Asha", 125000, true], ["Bala", -45000, false]]);
    assert.deepEqual(rows.former.map((r) => r.name), ["Chitra"]);
    // a response that says verified but holds figures while locked: still hidden
    const sneaky = { ...verified(), financialLock: { locked: true } };
    assert.ok(standingRows(sneaky, group).active.every((r) => r.balanceMinor === null));
    assert.ok(standingRows(locked(), group).active.every((r) => r.balanceMinor === null));
  });

  test("transfers and history rows hide amounts when not verified", () => {
    const row = { fromMemberId: "b2", toMemberId: "a1", amountMinor: 45000, involvesFormerMember: false };
    assert.deepEqual(transferRow(row, verified(), group), { key: "b2>a1", from: "Bala", to: "You", amount: "₹450.00", formerTag: false, aria: "Bala pays You ₹450.00" });
    const hidden = transferRow(row, locked(), group);
    assert.equal(hidden.amount, null);
    assert.equal(hidden.aria, "Bala to You, amount hidden");
    assert.equal(transferRow({ ...row, fromMemberId: "a1", toMemberId: "b2" }, verified(), group).aria, "You pay Bala ₹450.00");
    assert.equal(transferRow({ ...row, involvesFormerMember: true }, verified(), group).formerTag, true);

    const item = { sequence: 7, kind: "expense", description: "Dinner", deltaMinor: -30000, runningBalanceMinor: 95000, createdAt: "2026-12-08T10:00:00Z" };
    assert.deepEqual(
      (({ title, deltaText, deltaTone, runningText }) => ({ title, deltaText, deltaTone, runningText }))(historyRow(item, verified())),
      { title: "Dinner", deltaText: "−₹300.00", deltaTone: "owe", runningText: "₹950.00" }
    );
    const h2 = historyRow({ ...item, kind: "expense_reversal", description: null }, locked());
    assert.equal(h2.deltaText, null);
    assert.equal(h2.runningText, null);
    assert.equal(h2.title, "Expense changed or removed");
  });
});

describe("chip, names and bars", () => {
  test("reconciliation chip", () => {
    assert.equal(reconciliationChip(verified()).label, "✓ Verified");
    assert.equal(reconciliationChip(verified({ reconciliation: { state: "checking" } })).label, "Checking…");
    assert.equal(reconciliationChip(locked()).label, "Under review");
    assert.equal(reconciliationChip(undefined).label, "Checking…");
  });

  test("names: the viewer is 'You'; unknown ids are neutral", () => {
    const name = nameIndex(group);
    assert.equal(name("a1"), "You");
    assert.equal(name("a1", { you: false }), "Asha");
    assert.equal(name("zz"), "Former member");
  });

  test("bars are exact integer per mille of the largest balance; tiny non-zero stays visible", () => {
    const rows = verified().balances;
    assert.equal(barPermille(125000, rows), 1000);
    assert.equal(barPermille(-45000, rows), 360);
    assert.equal(barPermille(0, rows), 0);
    assert.equal(barPermille(1, [{ balanceMinor: 9007199254740991 }, { balanceMinor: 1 }]), 1);
    assert.equal(barPermille(null, rows), 0);
    assert.equal(barPermille(5, [{ balanceMinor: null }]), 0);
  });
});
