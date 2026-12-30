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

test("days due: every day of past years, up to today this year, none ahead", () => {
  const on = (utc) => c.indiaNow(new Date(utc));
  const feb29 = on("2028-02-29T06:00:00Z");
  assert.deepEqual([2027, 2028, 2029].map((year) => c.daysDue(year, feb29)), [365, 60, 0]);
  // Midnight in India on New Year's Eve
  assert.deepEqual([2027, 2028].map((year) => c.daysDue(year, on("2027-12-31T18:29:59Z"))), [365, 0]);
  assert.deepEqual([2027, 2028].map((year) => c.daysDue(year, on("2027-12-31T18:30:00Z"))), [365, 1]);
  assert.equal(c.daysDue(2028, on("2028-12-31T06:00:00Z")), 366);
  assert.equal(c.amountOfDays(0), 0);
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

test("now in India: date, day number and time, across midnight and leap days", () => {
  for (const [utc, expected] of [
    ["2026-12-31T18:29:59Z", { year: 2026, day: 365, date: "2026-12-31", time: "23:59" }],
    ["2026-12-31T18:30:00Z", { year: 2027, day: 1, date: "2027-01-01", time: "00:00" }],
    ["2027-02-25T03:30:00Z", { year: 2027, day: 56, date: "2027-02-25", time: "09:00" }],
    ["2028-12-31T03:30:00Z", { year: 2028, day: 366, date: "2028-12-31", time: "09:00" }],
  ]) {
    assert.deepEqual(c.indiaNow(new Date(utc)), expected);
  }
  assert.equal(c.addDays("2027-12-31", 1), "2028-01-01");
  assert.equal(c.addDays("2028-02-28", 1), "2028-02-29");
});

test("the day in India doesn't depend on the server's time zone", () => {
  const script = `const c = require(${JSON.stringify(path.join(__dirname, "../../src/services/savings/challenge"))});
    process.stdout.write(JSON.stringify(c.indiaNow(new Date("2027-02-24T19:00:00Z"))));`;
  for (const TZ of ["UTC", "America/Los_Angeles", "Pacific/Kiritimati"]) {
    const out = execFileSync(process.execPath, ["-e", script], { env: { ...process.env, TZ } });
    assert.deepEqual(JSON.parse(out), { year: 2027, day: 56, date: "2027-02-25", time: "00:30" });
  }
});

/* A chosen start date */

test("a challenge ends on 31 December of the year it starts in, leap years included", () => {
  for (const [start, days] of [
    ["2027-01-01", 365], ["2027-01-20", 346], ["2027-02-01", 334], ["2027-12-31", 1],
    ["2028-01-01", 366], ["2028-02-01", 335], ["2028-02-29", 307], ["2028-03-01", 306],
  ]) {
    const year = c.yearOf(start);
    const list = c.buildDays(year, start);
    assert.deepEqual([list[0].date, list.at(-1).date, list.length], [start, `${year}-12-31`, days], start);
    assert.equal(c.daysInYear(year, start), days);
    assert.deepEqual([list[0].amount, list.at(-1).amount], [1, days]);
    assert.equal(c.targetAmount(year, start), (days * (days + 1)) / 2);
  }
});

test("later challenges begin on 1 January, and every date finds its day", () => {
  for (const start of ["2027-01-05", "2028-02-29", "2027-12-31"]) {
    let expected = Date.parse(start);
    for (let year = c.yearOf(start); year < c.yearOf(start) + 6; year += 1) {
      for (const { date, day } of c.buildDays(year, start)) {
        assert.equal(Date.parse(date), expected);
        assert.deepEqual(c.dayOn(date, start), { year, day });
        expected += 86400000;
      }
    }
    assert.equal(c.dayOn(c.addDays(start, -1), start), null);
  }
});

test("days due and the year to open follow the start date", () => {
  const on = (date) => ({ date });
  assert.deepEqual(["2026-12-30", "2027-01-19", "2027-01-20", "2027-01-23", "2027-12-31", "2028-06-01"].map((d) => c.daysDue(2027, on(d), "2027-01-20")), [0, 0, 1, 4, 346, 346]);
  const at = (utc) => c.defaultYear(new Date(utc), "2027-01-20");
  assert.deepEqual(["2026-12-30T06:00:00Z", "2027-12-31T18:29:59Z", "2027-12-31T18:30:00Z"].map(at), [2027, 2027, 2028]);
});

test("ids: 1 January keeps the existing form, other starts carry their date", () => {
  assert.equal(c.challengeId(2027, "2027-01-01"), "daily-savings-2027");
  assert.equal(c.challengeId(2027, "2027-01-05"), "daily-savings-2027-01-05");
  assert.equal(c.challengeId(2028, "2027-01-05"), "daily-savings-2028");
  assert.equal(c.yearOfChallenge("daily-savings-2027-01-05"), 2027);
});
