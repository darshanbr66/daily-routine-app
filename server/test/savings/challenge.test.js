/** Savings calendar: pure logic, no database. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const c = require("../../src/services/savings/challenge");

test("entries, targets and last days for normal, leap and century years", () => {
  for (const [year, days, target] of [
    [2027, 365, 66795],
    [2028, 366, 67161],
    [2096, 366, 67161],
    [2100, 365, 66795], // divisible by 100 but not 400
  ]) {
    const list = c.buildDays(year);
    assert.equal(list.length, days);
    assert.equal(c.targetAmount(year), target);
    assert.equal(list.reduce((sum, d) => sum + d.amount, 0), target);
    assert.deepEqual(list[0], { day: 1, date: `${year}-01-01`, amount: 1 });
    assert.deepEqual(list.at(-1), { day: days, date: `${year}-12-31`, amount: days });
  }
  assert.equal(c.isLeapYear(2000), true);
});

test("29 February exists only in leap years", () => {
  assert.equal(c.dayDetails(2028, 60).date, "2028-02-29");
  assert.equal(c.dayDetails(2028, 61).date, "2028-03-01");
  assert.equal(c.dayDetails(2027, 60).date, "2027-03-01");
});

test("every supported year: each date once, consecutive, inside the year", () => {
  for (let year = c.MIN_YEAR; year <= c.MAX_YEAR; year += 1) {
    const list = c.buildDays(year);
    list.forEach((d, i) => {
      assert.ok(d.date.startsWith(`${year}-`));
      assert.equal(d.amount, i + 1);
      if (i) assert.equal(Date.parse(d.date) - Date.parse(list[i - 1].date), 86400000);
    });
  }
});

test("challenge ids round-trip", () => {
  assert.equal(c.challengeId(2027), "daily-savings-2027");
  assert.equal(c.yearOfChallenge("daily-savings-2031"), 2031);
});

test("default year follows India's calendar and stays in range", () => {
  assert.equal(c.defaultYear(new Date("2026-12-28T10:00:00Z")), 2027);
  assert.equal(c.defaultYear(new Date("2027-12-31T18:29:59Z")), 2027);
  assert.equal(c.defaultYear(new Date("2027-12-31T18:30:00Z")), 2028); // midnight IST
  assert.equal(c.defaultYear(new Date("2150-01-01T00:00:00Z")), 2100);
});

test("the server's time zone doesn't change the dates", () => {
  const file = path.join(__dirname, "../../src/services/savings/challenge.js");
  const script = `process.stdout.write(JSON.stringify(require(${JSON.stringify(file)}).buildDays(2028)))`;
  const expected = JSON.stringify(c.buildDays(2028));
  for (const TZ of ["Pacific/Kiritimati", "America/Los_Angeles", "Asia/Kolkata"]) {
    const out = execFileSync(process.execPath, ["-e", script], { env: { ...process.env, TZ } });
    assert.equal(String(out), expected, TZ);
  }
});
