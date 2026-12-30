import { test } from "node:test";
import assert from "node:assert/strict";

import { describeSavingsRecord, overviewTiles, productEmailStatus } from "./userActivity.js";
import { TABS, tabLink } from "./userTabs.js";

test("product emails: consent alone doesn't mean they are sent", () => {
  const on = { productUpdates: true, isEmailVerified: true, emailSuppressed: null };
  assert.equal(productEmailStatus(on), "On");
  assert.equal(productEmailStatus({ ...on, productUpdates: false, emailSuppressed: "bounce" }), "Off");
  assert.match(productEmailStatus({ ...on, emailSuppressed: "bounce" }), /blocked.*returned/);
  assert.match(productEmailStatus({ ...on, emailSuppressed: "complaint" }), /spam/);
  assert.match(productEmailStatus({ ...on, isEmailVerified: false }), /confirmed/);
});

test("the overview has a tile for every tab but Profile, in the same order", () => {
  const none = { total: 0, completed: 0, upcoming: 0, active: 0 };
  const tiles = overviewTiles({
    tasks: none, habits: none, goals: none, events: none, notes: none, routines: none,
    shared: { sent: 2, received: 1 }, savings: { savedDays: 1 }, split: { activeGroups: 3 },
  });
  assert.deepEqual(tiles.map(([tab]) => tab), TABS.slice(1));
  assert.deepEqual(tiles.at(-2), ["Savings", 1, "day saved"]);
});

test("tab links survive the & in Split & Settle", () => {
  assert.equal(new URLSearchParams(tabLink("Split & Settle")).get("tab"), "Split & Settle");
});

test("savings records in words", () => {
  assert.equal(describeSavingsRecord({ action: "saved" }), "Saved");
  assert.equal(describeSavingsRecord({ action: "reversal", day: 4 }), "Returned to Extra Savings");
  assert.equal(describeSavingsRecord({ action: "reversal", day: null }), "Deposit reversed");
  assert.equal(describeSavingsRecord({ action: "new_kind" }), "new_kind");
});
