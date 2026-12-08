/**
 * Expense form ⇄ request body (pure; `npm run test:unit`). The module
 * only parses and arranges — every split figure comes from the server.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { balanceSentence, headerBalance, buildExpenseBody, buildMoneyBody, emptyForm, formFromExpense, previewProblem, todayLocal } from "./expenseForm.js";

const group = {
  me: { memberId: "a" },
  members: [
    { id: "a", status: "active" },
    { id: "b", status: "active" },
    { id: "c", status: "active" },
    { id: "x", status: "left" },
  ],
};

describe("expense form", () => {
  test("new form: viewer pays, equal split between active members, today's date", () => {
    const form = emptyForm(group, new Date(2026, 11, 8));
    assert.equal(form.payerId, "a");
    assert.deepEqual(form.participants, ["a", "b", "c"]);
    assert.equal(form.expenseDate, "2026-12-08");
    assert.equal(todayLocal(new Date(2026, 0, 5)), "2026-01-05");
  });

  test("equal split, single payer → explicit payer amount from the parsed total", () => {
    const form = { ...emptyForm(group), amount: "₹1,412.50" };
    const { ok, body } = buildMoneyBody(form);
    assert.equal(ok, true);
    assert.deepEqual(body, {
      amountMinor: 141250,
      splitMethod: "equal",
      payers: [{ memberId: "a", paidMinor: 141250 }],
      splitInput: { participants: ["a", "b", "c"] },
    });
  });

  test("split equally between payers → payersEqually (the server computes the amounts)", () => {
    const form = { ...emptyForm(group), amount: "100", payerMode: "equal", payerIds: ["a", "b"] };
    const { body } = buildMoneyBody(form);
    assert.deepEqual(body.payersEqually, ["a", "b"]);
    assert.equal(body.payers, undefined);
  });

  test("text is parsed, never rounded: bad input is an error, not a guess", () => {
    const form = { ...emptyForm(group), amount: "12.345" };
    const { ok, errors } = buildMoneyBody(form);
    assert.equal(ok, false);
    assert.ok(errors.amount);
  });

  test("percentages, shares, exact and itemized map to the engine input", () => {
    const base = { ...emptyForm(group), amount: "300" };
    assert.deepEqual(buildMoneyBody({ ...base, method: "percentage", percent: { a: "33.33", b: "33.33%", c: "33.34", x: "" } }).body.splitInput, {
      percent: [
        { memberId: "a", bps: 3333 },
        { memberId: "b", bps: 3333 },
        { memberId: "c", bps: 3334 },
      ],
    });
    assert.deepEqual(buildMoneyBody({ ...base, method: "shares", shares: { a: "1.5", b: "0", c: "1" } }).body.splitInput, {
      shares: [
        { memberId: "a", shareUnits: 150 },
        { memberId: "b", shareUnits: 0 },
        { memberId: "c", shareUnits: 100 },
      ],
    });
    assert.deepEqual(buildMoneyBody({ ...base, method: "exact", exact: { a: "100", b: "0", c: "200.00" } }).body.splitInput, {
      exact: [
        { memberId: "a", amountMinor: 10000 },
        { memberId: "c", amountMinor: 20000 },
      ],
    });
    const itemized = buildMoneyBody({
      ...base,
      method: "itemized",
      items: [{ label: " Pizza ", amount: "250", consumers: ["a", "b"] }],
      adjustments: { tax: "50", service: "", tip: "0", discount: "" },
    });
    assert.equal(itemized.ok, true);
    assert.deepEqual(itemized.body.splitInput, {
      items: [{ label: "Pizza", amountMinor: 25000, consumers: [{ memberId: "a" }, { memberId: "b" }] }],
      adjustments: { taxMinor: 5000 },
    });
  });

  test("full body: no clientShares; confirmDuplicate only on create; version + reason on edit", () => {
    const form = { ...emptyForm(group), description: "  Dinner ", amount: "90" };
    const created = buildExpenseBody(form, "INR", { confirmDuplicate: true });
    assert.equal(created.ok, true);
    assert.equal(created.body.description, "Dinner");
    assert.equal(created.body.confirmDuplicate, true);
    assert.equal(created.body.clientShares, undefined);
    const edited = buildExpenseBody({ ...form, reason: "typo" }, "INR", { version: 3, confirmDuplicate: true });
    assert.equal(edited.body.version, 3);
    assert.equal(edited.body.reason, "typo");
    assert.equal(edited.body.confirmDuplicate, undefined);
    assert.ok(buildExpenseBody({ ...form, description: " " }, "INR").errors.description);
  });

  test("edit form round-trips an expense view", () => {
    const expense = {
      description: "Hotel",
      amountMinor: 300000,
      currency: "INR",
      expenseDate: "2026-12-01",
      category: "stay",
      notes: "",
      payers: [
        { memberId: "a", paidMinor: 200000 },
        { memberId: "b", paidMinor: 100000 },
      ],
      splitMethod: "shares",
      splitInput: { shares: [{ memberId: "a", shareUnits: 150 }, { memberId: "c", shareUnits: 100 }] },
    };
    const form = formFromExpense(expense, group);
    assert.equal(form.payerMode, "amounts");
    const { body } = buildMoneyBody(form);
    assert.deepEqual(body.payers, expense.payers);
    assert.deepEqual(body.splitInput, expense.splitInput);
    assert.equal(body.amountMinor, 300000);
  });

  test("preview refusals become remainder sentences from the server's details", () => {
    const err = (code, details) => ({ response: { data: { code, details, message: "m" } } });
    assert.match(previewProblem(err("SPLIT_TOTAL_MISMATCH", { differenceMinor: -1200 })), /₹12\.00 left to assign/);
    assert.match(previewProblem(err("SPLIT_TOTAL_MISMATCH", { differenceMinor: 50 })), /₹0\.50 too much/);
    assert.match(previewProblem(err("PERCENT_TOTAL_MISMATCH", { differenceBps: -1 })), /0\.01% left to assign/);
    assert.equal(previewProblem(err("AMOUNT_TOO_SMALL_FOR_PARTICIPANTS", {})), "m");
  });

  test("header shows a figure only for a server-verified balance", () => {
    assert.equal(headerBalance({ balanceMinor: -5, balanceStatus: "verified" }).text, "You owe ₹0.05");
    assert.equal(headerBalance({ balanceMinor: 0, balanceStatus: "verified" }).text, "All settled up");
    for (const me of [
      { balanceMinor: null, balanceStatus: "unverified" },
      { balanceMinor: 500, balanceStatus: "unverified" }, // a figure with a bad status is still not shown
      { balanceMinor: 500 }, // an old response without status
      { balanceMinor: "500", balanceStatus: "verified" },
      null,
    ]) {
      const out = headerBalance(me);
      assert.equal(out.tone, "verifying");
      assert.doesNotMatch(out.text, /₹/);
    }
  });

  test("balance sentence", () => {
    assert.deepEqual(balanceSentence(0), { tone: "settled", text: "All settled up" });
    assert.equal(balanceSentence(150000).text, "You are owed ₹1,500.00");
    assert.equal(balanceSentence(-5).text, "You owe ₹0.05");
  });
});
