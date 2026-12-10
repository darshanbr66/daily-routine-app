/**
 * Phase 4 (§9.4; R7, S6): previously loaded figures are cleared as soon
 * as any response says a group is locked or unverified, and a response
 * that left before the lock can never bring figures back.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  createFinancialState,
  declaresHiddenDeep,
  figure,
  groupIdFromUrl,
  hasFigures,
  hiddenGroupsIn,
  isLockedError,
  lockBannerText,
  observeError,
  observeResponse,
  purgeAction,
  scrubFigures,
  scrubGroupCard,
  showFigures,
  verifiedGroupsIn,
} from "./balances.js";

const G = "aaaaaaaaaaaaaaaaaaaaaaaa";
const H = "bbbbbbbbbbbbbbbbbbbbbbbb";
const lockView = { locked: true, message: "Balances are being verified.", reference: "R-7KQ2-M9XD", since: "2026-12-08" };

const verifiedGroup = (id = G) => ({
  id,
  balanceStatus: "verified",
  financialLock: { locked: false },
  me: { memberId: "m1", balanceMinor: 1250, balanceStatus: "verified" },
  members: [{ id: "m1", balanceMinor: 1250 }, { id: "m2", balanceMinor: -1250 }],
});
const lockedGroup = (id = G) => ({
  id,
  balanceStatus: "locked",
  financialLock: lockView,
  me: { memberId: "m1", balanceMinor: null, balanceStatus: "locked" },
  members: [{ id: "m1", balanceMinor: null }],
});
const visibleExpense = {
  id: "e1",
  groupId: G,
  amountMinor: 90000,
  payers: [{ memberId: "m1", paidMinor: 90000 }],
  shares: [{ memberId: "m1", shareMinor: 45000 }, { memberId: "m2", shareMinor: 45000 }],
  splitInput: { items: [{ label: "Pizza", amountMinor: 90000, consumers: [{ memberId: "m1", shareUnits: 100 }] }], adjustments: { taxMinor: 5 } },
  details: { members: [{ memberId: "m1", subtotalMinor: 1 }] },
  receipts: [{ id: "r1", size: 10 }],
  financialsHidden: false,
};
const hiddenExpense = {
  ...visibleExpense,
  amountMinor: null,
  payers: [{ memberId: "m1", paidMinor: null }],
  shares: [{ memberId: "m1", shareMinor: null }],
  splitInput: { items: [{ label: "Pizza", amountMinor: null, consumers: [{ memberId: "m1", shareUnits: null }] }], adjustments: { taxMinor: null } },
  details: null,
  receipts: [],
  receiptCount: 1,
  receiptsHidden: true,
  financialsHidden: true,
};

describe("reading responses", () => {
  test("hidden: locked or unverified status, a lock, or a hidden expense — at any depth", () => {
    assert.equal(declaresHiddenDeep(verifiedGroup()), false);
    assert.equal(declaresHiddenDeep(lockedGroup()), true);
    assert.equal(declaresHiddenDeep({ balanceStatus: "unverified" }), true);
    assert.equal(declaresHiddenDeep({ expense: hiddenExpense, balances: { balanceStatus: "locked" } }), true);
    assert.equal(declaresHiddenDeep({ items: [visibleExpense, hiddenExpense] }), true);
    assert.equal(declaresHiddenDeep({ pages: [{ items: [visibleExpense] }] }), false);
  });

  test("which groups a response hides or verifies", () => {
    assert.deepEqual([...hiddenGroupsIn(lockedGroup())], [G]);
    assert.deepEqual([...hiddenGroupsIn({ items: [hiddenExpense] }, H)], [H], "the request's group wins");
    assert.deepEqual([...hiddenGroupsIn([verifiedGroup(G), lockedGroup(H)])], [H], "groups list: per card");
    assert.deepEqual([...verifiedGroupsIn([verifiedGroup(G), lockedGroup(H)])], [G]);
    assert.deepEqual([...verifiedGroupsIn(verifiedGroup())], [G]);
    assert.deepEqual([...verifiedGroupsIn({ expense: visibleExpense, balances: { balanceStatus: "verified" } }, G)], [], "expense responses never lift");
    assert.deepEqual([...verifiedGroupsIn({ ...verifiedGroup(), financialLock: lockView })], []);
    // a list about ONE group (revisions) is read as a whole, never as group cards
    const revisions = [{ version: 1, snapshot: { amountMinor: null }, financialsHidden: true }];
    assert.deepEqual([...hiddenGroupsIn(revisions, G)], [G]);
    assert.deepEqual([...verifiedGroupsIn([{ version: 1, financialsHidden: false, balanceStatus: "verified", id: H }], G)], []);
  });

  test("423 GROUP_LOCKED is recognised; other errors are not", () => {
    assert.equal(isLockedError({ response: { status: 423, data: { code: "GROUP_LOCKED" } } }), true);
    assert.equal(isLockedError({ response: { status: 423, data: new Uint8Array(0) } }), true, "blob bodies (receipt downloads)");
    assert.equal(isLockedError({ response: { status: 404, data: { code: "NOT_FOUND" } } }), false);
    assert.equal(isLockedError(new Error("offline")), false);
  });

  test("group id from a Split & Settle URL", () => {
    assert.equal(groupIdFromUrl(`/split/groups/${G}/expenses/x`), G);
    assert.equal(groupIdFromUrl(`/split/groups/${G}`), G);
    assert.equal(groupIdFromUrl("/split/groups"), null);
  });
});

describe("figures in cached data", () => {
  test("hasFigures finds amounts, breakdowns, receipt lists and bytes; a redacted view has none", () => {
    assert.equal(hasFigures(verifiedGroup()), true);
    assert.equal(hasFigures(visibleExpense), true);
    assert.equal(hasFigures({ pages: [{ items: [visibleExpense] }], pageParams: [null] }), true, "infinite query data");
    assert.equal(hasFigures(lockedGroup()), false);
    assert.equal(hasFigures(hiddenExpense), false);
    assert.equal(hasFigures(new Blob(["receipt"])), true);
    assert.equal(hasFigures({ details: { reason: "x", reference: "R-1" } }), false, "423 details are not a breakdown");
  });

  test("scrubFigures leaves nothing behind and marks the copy hidden; the original is unchanged", () => {
    const copy = scrubFigures({ pages: [{ items: [visibleExpense] }] });
    assert.equal(hasFigures(copy), false);
    const item = copy.pages[0].items[0];
    assert.equal(item.financialsHidden, true);
    assert.equal(item.splitInput.items[0].label, "Pizza");
    assert.deepEqual(item.payers, [{ memberId: "m1", paidMinor: null }]);
    assert.equal(visibleExpense.amountMinor, 90000);
    const group = scrubFigures(verifiedGroup());
    assert.equal(group.balanceStatus, "locked");
    assert.equal(hasFigures(group), false);
  });

  test("purgeAction: every query of the group goes, other groups stay, lists lose only that card", () => {
    for (const kind of ["group", "expenses", "expense", "revisions", "receipt", "balances", "member-balance", "settlements", "settlement", "transitions", "activity"]) {
      assert.equal(purgeAction(["split", kind, G, "x"], G), "remove", kind);
      assert.equal(purgeAction(["split", kind, H, "x"], G), "keep", kind);
    }
    assert.equal(purgeAction(["split", "groups", "active"], G), "scrub-card");
    assert.equal(purgeAction(["split", "preview", JSON.stringify({ groupId: G, amountMinor: 1 })], G), "remove");
    assert.equal(purgeAction(["split", "preview", JSON.stringify({ groupId: H })], G), "keep");
    assert.equal(purgeAction(["notes", "list"], G), "keep");
    const cards = scrubGroupCard([{ ...verifiedGroup(G), myBalanceMinor: 5 }, { ...verifiedGroup(H), myBalanceMinor: 7 }], G);
    assert.equal(cards[0].myBalanceMinor, null);
    assert.equal(cards[0].balanceStatus, "locked");
    assert.equal(cards[1].myBalanceMinor, 7);
  });
});

describe("hidden state with request tickets", () => {
  test("a lock signal hides at once; only a later whole-group verified response lifts it", () => {
    const state = createFinancialState();
    const events = [];
    state.subscribe((event) => events.push(event.type));
    const early = state.ticket(); // request sent before the lock
    observeResponse(state, { data: lockedGroup(), groupId: G, ticket: state.ticket() });
    assert.equal(state.isHidden(G), true);
    assert.equal(state.verify(G, early), false, "a response from before the lock can't lift it");
    assert.equal(state.isHidden(G), true);
    const late = state.ticket();
    observeResponse(state, { data: verifiedGroup(), groupId: G, ticket: late });
    assert.equal(state.isHidden(G), false);
    assert.deepEqual(events, ["hidden", "verified"]);
  });

  test("a slow response sent before the lock is scrubbed when it arrives", () => {
    const state = createFinancialState();
    const before = state.ticket();
    observeError(state, { error: { response: { status: 423, data: { code: "GROUP_LOCKED" } } }, groupId: G });
    const stale = observeResponse(state, { data: { pages: [{ items: [visibleExpense] }] }, groupId: G, ticket: before });
    assert.equal(hasFigures(stale), false);
    const staleGroup = observeResponse(state, { data: verifiedGroup(), groupId: G, ticket: before });
    assert.equal(hasFigures(staleGroup), false);
    assert.equal(state.isHidden(G), true);
    // other groups are unaffected
    const other = observeResponse(state, { data: verifiedGroup(H), groupId: H, ticket: before });
    assert.equal(other.me.balanceMinor, 1250);
  });

  test("groups list: a locked card hides its group; a stale card of a hidden group is scrubbed", () => {
    const state = createFinancialState();
    const before = state.ticket();
    observeResponse(state, { data: [lockedGroup(G)], ticket: state.ticket() });
    assert.equal(state.isHidden(G), true);
    const list = observeResponse(state, { data: [{ ...verifiedGroup(G), myBalanceMinor: 3 }, { ...verifiedGroup(H), myBalanceMinor: 4 }], ticket: before });
    assert.equal(list[0].myBalanceMinor, null);
    assert.equal(list[1].myBalanceMinor, 4);
  });

  test("a revisions list for a hidden group hides it; a stale revisions list is scrubbed", () => {
    const state = createFinancialState();
    const before = state.ticket();
    observeResponse(state, { data: [{ version: 1, snapshot: { amountMinor: null }, financialsHidden: true }], groupId: G, ticket: state.ticket() });
    assert.equal(state.isHidden(G), true);
    const stale = observeResponse(state, { data: [{ version: 1, snapshot: { amountMinor: 900 }, financialsHidden: false }], groupId: G, ticket: before });
    assert.equal(hasFigures(stale), false);
    assert.equal(stale[0].financialsHidden, true);
  });

  test("expense write responses that hide the group mark it hidden; non-423 errors don't", () => {
    const state = createFinancialState();
    observeError(state, { error: { response: { status: 409, data: { code: "EXPENSE_CONFLICT" } } }, groupId: G });
    assert.equal(state.isHidden(G), false);
    observeResponse(state, { data: { expense: hiddenExpense, balances: { balanceStatus: "locked" } }, groupId: G, ticket: state.ticket() });
    assert.equal(state.isHidden(G), true);
  });
});

describe("rendering decisions", () => {
  test("figures show only for a visible, verified group and an item that says so", () => {
    assert.equal(showFigures({ hidden: false, group: verifiedGroup() }), true);
    assert.equal(showFigures({ hidden: true, group: verifiedGroup() }), false, "client saw a lock since");
    assert.equal(showFigures({ hidden: false, group: lockedGroup() }), false);
    assert.equal(showFigures({ hidden: false, group: { ...verifiedGroup(), balanceStatus: "unverified" } }), false);
    assert.equal(showFigures({ item: visibleExpense }), true);
    assert.equal(showFigures({ item: hiddenExpense }), false);
    assert.equal(showFigures({ item: { amountMinor: 5 } }), false, "no explicit flag → hidden");
    assert.equal(figure(1250, true), 1250);
    assert.equal(figure(1250, false), null);
    assert.equal(figure(null, true), null);
  });

  test("banner: public reference and date only", () => {
    assert.equal(lockBannerText(verifiedGroup()), null);
    const text = lockBannerText(lockedGroup(), (d) => `on ${d}`);
    assert.equal(text.title, "Balances are being checked");
    assert.match(text.body, /transfer ownership/);
    assert.equal(text.footer, "Under review since on 2026-12-08 · Reference R-7KQ2-M9XD");
    const odd = lockBannerText({ balanceStatus: "locked", financialLock: { locked: true, reference: "INC-20261208-deadbeef" } });
    assert.equal(odd.footer, null, "anything that isn't a public reference is never shown");
    assert.equal(lockBannerText({ balanceStatus: "unverified", financialLock: { locked: false } }).footer, null);
  });
});
