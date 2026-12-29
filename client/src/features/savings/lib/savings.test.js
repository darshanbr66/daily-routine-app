import { test } from "node:test";
import assert from "node:assert/strict";

import { formatChartDate, formatIst, formatRupees } from "./format.js";
import { createRequestKeys } from "./requestKey.js";
import { createSaveQueue } from "./saveQueue.js";
import { buildMonths, currentMonth } from "./months.js";
import { formatTime, reminderStatus } from "./reminders.js";
import { anotherDayQuestion, clickDay } from "./daySelection.js";
import { describeDayTransaction, describeEvent, describeTransfer } from "./transactions.js";
import { pathAfterLogin, savingsReturnPath } from "./returnPath.js";
import { outstandingDays, pickYear, withDaySaved, withEntry } from "./yearState.js";

const yearData = () => ({
  year: 2027,
  entries: [1, 2, 3].map((day) => ({ day, date: `2027-01-0${day}`, amount: day, saved: false, savedAt: null, contributionAmount: 0, extraAmount: 0, outstandingAmount: day, additionalAmount: 0 })),
  // 2 January: days 1 and 2 are due, day 3 is ahead
  summary: { targetAmount: 6, savedAmount: 0, remainingAmount: 6, totalDays: 3, savedDays: 0, percentage: 0, additionalAmount: 0, outstandingAmount: 3, outstandingDays: 2, today: "2027-01-02" },
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("formats", () => {
  assert.equal(formatRupees(1), "Rs. 1");
  assert.equal(formatRupees(66795), "Rs. 66,795");
  assert.equal(formatChartDate("2028-02-29"), "29-02-2028");
});

test("timestamps are shown in IST, across midnight", () => {
  const text = formatIst("2027-01-01T18:45:00.000Z").toLowerCase();
  assert.match(text, /^2 jan 2027, 12:15:00\sam ist$/);
});

test("ticking updates the entry and summary without changing the original", () => {
  const data = yearData();
  const next = withDaySaved(data, 2, true);
  assert.equal(next.entries[1].saved, true);
  assert.deepEqual(next.summary, { targetAmount: 6, savedAmount: 2, remainingAmount: 4, totalDays: 3, savedDays: 1, percentage: 33.3, additionalAmount: 0, outstandingAmount: 1, outstandingDays: 1, today: "2027-01-02" });
  assert.equal(data.entries[1].saved, false);
  assert.deepEqual(withDaySaved(next, 2, false), data);
  assert.equal(withDaySaved(next, 2, true), next);
  assert.equal(withDaySaved(undefined, 2, true), undefined);
});

test("clicking: the first day saves, another one asks, a saved one unsaves", () => {
  const none = yearData();
  assert.deepEqual(clickDay(none, 2), { saved: true });
  const one = withDaySaved(none, 2, true);
  assert.deepEqual(clickDay(one, 3), { savedDays: [2] });
  const two = withDaySaved(one, 3, true);
  assert.deepEqual(clickDay(two, 1), { savedDays: [2, 3] });
  for (const day of [2, 3]) assert.deepEqual(clickDay(two, day), { saved: false });
  // With everything unsaved again, the next day is a first day
  assert.deepEqual(clickDay(withDaySaved(one, 2, false), 3), { saved: true });
});

test("clicking: a partly funded day isn't a saved day, additional money doesn't matter", () => {
  const data = yearData();
  const partial = withEntry(data, { ...data.entries[2], extraAmount: 2 });
  assert.deepEqual(clickDay(partial, 1), { saved: true });
  assert.deepEqual(clickDay(partial, 3), { saved: true });
  const saved = withDaySaved(data, 2, true);
  const added = withEntry(saved, { ...saved.entries[1], additionalAmount: 50 });
  assert.deepEqual(clickDay(added, 2), { saved: false });
});

test("the question names up to three saved days, then counts them", () => {
  assert.equal(anotherDayQuestion([36], 40), "You have already saved Day 36. Do you also want to save Day 40?");
  assert.match(anotherDayQuestion([36, 40], 41), /^You have already saved Day 36 and Day 40\. /);
  assert.match(anotherDayQuestion([1, 36, 40], 41), /^You have already saved Day 1, Day 36 and Day 40\. /);
  assert.match(anotherDayQuestion([1, 2, 3, 4], 5), /^You have already saved 4 other days\. /);
});

test("additional money is counted apart from the challenge and from outstanding", () => {
  const ticked = withDaySaved(yearData(), 2, true);
  const added = withEntry(ticked, { ...ticked.entries[1], additionalAmount: 50 });
  assert.deepEqual(added.summary, { ...ticked.summary, additionalAmount: 50 });
  // Unticking takes back the target only
  const unticked = withDaySaved(added, 2, false);
  assert.deepEqual([unticked.entries[1].additionalAmount, unticked.entries[1].outstandingAmount], [50, 2]);
  assert.deepEqual([unticked.summary.savedAmount, unticked.summary.additionalAmount, unticked.summary.outstandingAmount], [0, 50, 3]);
});

test("outstanding: unpaid and partly paid days up to today, never days ahead", () => {
  const data = yearData();
  const partial = withEntry(data, { ...data.entries[1], extraAmount: 1, outstandingAmount: 1 });
  assert.deepEqual(outstandingDays(partial).map((e) => [e.day, e.outstandingAmount]), [[1, 1], [2, 1]]);
  assert.deepEqual([partial.summary.outstandingAmount, partial.summary.outstandingDays], [2, 2]);
  assert.equal(partial.entries[2].amount, 3, "the next day's target stays");
  const filled = withDaySaved(partial, 2, true);
  assert.deepEqual([filled.entries[1].contributionAmount, filled.entries[1].extraAmount], [1, 1]);
  assert.deepEqual(outstandingDays(filled).map((e) => e.day), [1]);
});

test("transactions say where the money came from and went", () => {
  const date = "2027-01-07";
  assert.equal(describeTransfer({ source: "outside", destination: "extra_savings", date: null }), "New money to Extra Savings");
  assert.equal(describeTransfer({ source: "extra_savings", destination: "day", date }), "From Extra Savings to 07-01-2027");
  assert.equal(describeTransfer({ source: "day", destination: "extra_savings", date }), "From 07-01-2027 to Extra Savings");
  assert.equal(describeTransfer({ source: "extra_savings", destination: "outside", date: null }), "Deposit reversed from Extra Savings");
  assert.equal(describeDayTransaction({ type: "additional" }), "Additional amount");
  assert.deepEqual(["saved", "unsaved", "additional", "additional_reversed"].map((action) => describeEvent({ action })), ["Saved", "Unsaved", "Additional", "Reversed additional"]);
});

test("the year in the URL is used only when supported", () => {
  const range = { minYear: 2027, maxYear: 2100, defaultYear: 2027 };
  assert.equal(pickYear("2028", range), 2028);
  for (const bad of [null, "", "2026", "2101", "abc", "20280"]) assert.equal(pickYear(bad, range), 2027);
});

/** Queue whose requests finish when the test says so. */
const setup = () => {
  const sent = [];
  const errors = [];
  const idle = [];
  const queue = createSaveQueue({
    send: (job) => new Promise((resolve, reject) => sent.push({ ...job, resolve: () => resolve({ day: job.day, saved: job.saved }), reject })),
    onError: (error, state) => errors.push(state),
    onIdle: (year) => idle.push(year),
  });
  return { queue, sent, errors, idle };
};

test("quick clicks on one day are sent in order, latest choice last", async () => {
  const { queue, sent, idle } = setup();
  for (const saved of [true, false, true, false]) queue.set({ year: 2027, day: 5, saved });
  assert.equal(sent.length, 1);
  sent[0].resolve();
  await tick();
  assert.deepEqual(sent.map((s) => s.saved), [true, false]);
  assert.deepEqual(idle, []);
  sent[1].resolve();
  await tick();
  assert.equal(sent.length, 2);
  assert.deepEqual(idle, [2027]);
});

test("clicking back to the state already sent needs no second request", async () => {
  const { queue, sent } = setup();
  for (const saved of [true, false, true]) queue.set({ year: 2027, day: 5, saved });
  sent[0].resolve();
  await tick();
  assert.equal(sent.length, 1);
});

test("days run in parallel, and each year goes idle on its own", async () => {
  const { queue, sent, idle } = setup();
  queue.set({ year: 2027, day: 1, saved: true });
  queue.set({ year: 2027, day: 2, saved: true });
  queue.set({ year: 2028, day: 1, saved: true });
  assert.equal(sent.length, 3);
  sent[2].resolve();
  await tick();
  assert.deepEqual(idle, [2028]);
  sent[0].resolve();
  sent[1].resolve();
  await tick();
  assert.deepEqual(idle, [2028, 2027]);
});

test("a failure reports the last state the server has, and the day can be retried", async () => {
  const { queue, sent, errors } = setup();
  queue.set({ year: 2027, day: 9, saved: true, entry: "before" });
  queue.set({ year: 2027, day: 9, saved: false });
  sent[0].resolve();
  await tick();
  sent[1].reject(new Error("offline"));
  await tick();
  assert.deepEqual(errors, [{ year: 2027, entry: { day: 9, saved: true } }]);
  queue.set({ year: 2027, day: 9, saved: false });
  assert.equal(sent.length, 3);
});

test("a first failure restores the entry as it was before the click", async () => {
  const { queue, sent, errors } = setup();
  const entry = { day: 9, saved: false, extraAmount: 4 };
  queue.set({ year: 2027, day: 9, saved: true, entry });
  sent[0].reject(new Error("offline"));
  await tick();
  assert.deepEqual(errors, [{ year: 2027, entry }]);
});

test("Extra Savings in a day counts once: partly funded, ticked, unticked", () => {
  const data = yearData();
  const partial = withEntry(data, { ...data.entries[2], extraAmount: 2 });
  assert.deepEqual([partial.summary.savedAmount, partial.summary.savedDays], [2, 0]);
  const ticked = withDaySaved(partial, 3, true);
  assert.deepEqual([ticked.summary.savedAmount, ticked.summary.savedDays, ticked.entries[2].extraAmount], [3, 1, 2]);
  const unticked = withDaySaved(ticked, 3, false);
  assert.deepEqual([unticked.summary.savedAmount, unticked.entries[2].extraAmount], [0, 0]);
});

const fullYear = (year) => {
  const days = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000;
  return Array.from({ length: days }, (_, i) => ({
    day: i + 1, amount: i + 1, saved: false, extraAmount: 0,
    date: new Date(Date.UTC(year, 0, i + 1)).toISOString().slice(0, 10),
  }));
};

test("months: first days, targets and leap years", () => {
  for (const [year, march1, february, total] of [[2027, 60, 1274, 66795], [2028, 61, 1334, 67161]]) {
    const months = buildMonths(fullYear(year));
    assert.equal(months.length, 12);
    assert.deepEqual([months[0].firstDay, months[1].firstDay, months[2].firstDay], [1, 32, march1]);
    assert.deepEqual([months[0].target, months[1].target], [496, february]);
    assert.equal(months.reduce((sum, m) => sum + m.target, 0), total);
  }
});

test("months: saved and remaining include partly funded days", () => {
  const entries = fullYear(2028);
  entries[59] = { ...entries[59], saved: true };
  entries[58] = { ...entries[58], extraAmount: 9 };
  const february = buildMonths(entries)[1];
  assert.deepEqual([february.saved, february.remaining], [69, 1334 - 69]);
});

test("the month opened first is the current one in India, or January", () => {
  const now = new Date("2027-02-28T18:30:00Z"); // 1 March, midnight IST
  assert.equal(currentMonth(2027, now), 2);
  assert.equal(currentMonth(2028, now), 0);
});

test("a retry keeps its request key; anything new gets another", () => {
  const keys = createRequestKeys();
  const first = keys.keyFor({ amount: 5 });
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.equal(keys.keyFor({ amount: 5 }), first);
  assert.notEqual(keys.keyFor({ amount: 6 }), first);
  const again = keys.keyFor({ amount: 5 });
  keys.done();
  assert.notEqual(keys.keyFor({ amount: 5 }), again);
});

test("reminder status says what is stopping reminders, or when they come", () => {
  const on = { enabled: true, emailVerified: true, pausedUntil: null, time: "09:00", year: null };
  assert.equal(reminderStatus(on), "On, 9:00 AM IST");
  assert.equal(reminderStatus({ ...on, year: 2028 }), "On, 9:00 AM IST, 2028 only");
  assert.equal(reminderStatus({ ...on, pausedUntil: "2027-03-05" }), "Paused until 05-03-2027");
  assert.equal(reminderStatus({ ...on, emailVerified: false }), "Confirm your email to start");
  assert.equal(reminderStatus({ ...on, enabled: false, pausedUntil: "2027-03-05" }), "Off");
  assert.deepEqual(["00:05", "12:00", "21:30"].map(formatTime), ["12:05 AM", "12:00 PM", "9:30 PM"]);
});

test("after signing in: back to the same Savings year, otherwise the dashboard", () => {
  const after = (pathname, search = "") => pathAfterLogin({ savingsLocation: { pathname, search } });
  assert.equal(after("/dashboard/savings", "?year=2028"), "/dashboard/savings?year=2028");
  assert.equal(after("/dashboard/savings/", "?year=2028&utm_source=x"), "/dashboard/savings?year=2028");
  assert.equal(after("/dashboard/savings"), "/dashboard/savings");
  assert.equal(after("/dashboard/tasks"), "/dashboard");
  for (const state of [null, undefined, {}, "https://evil.test", { savingsLocation: "https://evil.test" }]) {
    assert.equal(pathAfterLogin(state), "/dashboard");
  }
});

test("a link can't send anyone to another site or page", () => {
  for (const pathname of [
    "https://evil.test/dashboard/savings", "//evil.test/dashboard/savings", "/\\evil.test", "javascript:alert(1)",
    "/dashboard/savings/../../admin", "/dashboard/savings@evil.test",
  ]) {
    assert.equal(savingsReturnPath({ pathname, search: "?year=2027" }), null);
  }
  for (const search of ["?year=//evil.test", "?year=20277", "?year=2027%26next=//evil.test", "?next=https://evil.test"]) {
    assert.equal(savingsReturnPath({ pathname: "/dashboard/savings", search }), "/dashboard/savings");
  }
  // An unsupported year opens the page's default year
  const range = { minYear: 2027, maxYear: 2100, defaultYear: 2027 };
  assert.deepEqual(["1999", "2101", "2028"].map((year) => pickYear(year, range)), [2027, 2027, 2028]);
});
