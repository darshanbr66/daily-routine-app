/** Phase 7 presentation helpers. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { bucketBars, checkingText, heroText, monthBounds, personRow } from "./overviewView.js";

describe("home and people", () => {
  test("hero sentence by sign; checking groups named, never guessed", () => {
    assert.equal(heroText({ currency: "INR", netMinor: 125000, youAreOwedMinor: 170000, youOweMinor: 45000 }).title, "Overall you are owed ₹1,250.00");
    assert.equal(heroText({ currency: "INR", netMinor: -45000, youAreOwedMinor: 0, youOweMinor: 45000 }).title, "Overall you owe ₹450.00");
    assert.equal(heroText({ currency: "INR", netMinor: 0, youAreOwedMinor: 0, youOweMinor: 0 }).title, "You're all settled up");
    assert.equal(heroText(null).tone, "verifying");
    assert.equal(checkingText(0), null);
    assert.equal(checkingText(1), "1 group is being checked and not included.");
    assert.equal(checkingText(2), "2 groups are being checked and not included.");
  });

  test("person rows", () => {
    const row = personRow({ key: "u:1", name: "Priya", netMinor: -45000, groups: [{ groupName: "Flat" }] });
    assert.deepEqual([row.text, row.tone, row.groupsText], ["you owe ₹450.00", "owe", "Flat"]);
    assert.equal(personRow({ key: "u:2", name: "Ravi", netMinor: 90000, groups: [{}, {}] }).groupsText, "2 groups");
  });
});

describe("insights", () => {
  test("bars in per mille of the largest bucket; month bounds", () => {
    assert.deepEqual(bucketBars([{ totalMinor: 300 }, { totalMinor: 100 }, { totalMinor: 0 }]).map((b) => b.permille), [1000, 333, 0]);
    assert.deepEqual(bucketBars([]), []);
    assert.deepEqual(monthBounds(new Date("2026-12-10T10:00:00Z")), { from: "2026-12-01", to: "2026-12-10" });
  });
});
