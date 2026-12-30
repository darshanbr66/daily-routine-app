import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import { OutdatedApiError, requireCredits } from "./apiVersion.js";
import { CURRENCIES, formatMoney } from "./currency.js";
import { formatAmount, formatChartDate, formatIst, formatLongDate } from "./format.js";
import { describePending, pendingDays } from "./pending.js";
import { endDateOf, isAllowedStart, suggestedStart } from "./startDate.js";
import { createRequestKeys } from "./requestKey.js";
import { createSaveQueue } from "./saveQueue.js";
import { buildMonths, currentMonth, describeMonth } from "./months.js";
import { codeSentMessage, formatTime, reminderStatus } from "./reminders.js";
import { ANOTHER_DAY_QUESTION, clickDay } from "./daySelection.js";
import { describeDayTransaction, describeEvent, describeTransfer } from "./transactions.js";
import { pathAfterLogin, savingsReturnPath } from "./returnPath.js";
import { outstandingDays, pickYear, withDaySaved, withEntry } from "./yearState.js";

const yearData = () => ({
  year: 2027,
  entries: [1, 2, 3].map((day) => ({ day, date: `2027-01-0${day}`, amount: day, saved: false, savedAt: null, contributionAmount: 0, extraAmount: 0, outstandingAmount: day, additionalAmount: 0, credits: [] })),
  // 2 January: days 1 and 2 are due, day 3 is ahead
  summary: { targetAmount: 6, savedAmount: 0, remainingAmount: 6, totalDays: 3, savedDays: 0, percentage: 0, additionalAmount: 0, outstandingAmount: 3, outstandingDays: 2, today: "2027-01-02", creditMonth: "2027-01" },
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("formats", () => {
  assert.deepEqual([1, 100, 66795].map(formatAmount), ["1", "100", "66,795"]);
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
  assert.deepEqual(next.summary, { targetAmount: 6, savedAmount: 2, remainingAmount: 4, totalDays: 3, savedDays: 1, percentage: 33.3, additionalAmount: 0, outstandingAmount: 1, outstandingDays: 1, today: "2027-01-02", creditMonth: "2027-01" });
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

test("the question doesn't name days, so it can't suggest they were saved just now", () => {
  assert.equal(ANOTHER_DAY_QUESTION, "You've already saved other days. Do you also want to save this additional amount?");
});

/** The year as if `month` were the current one. */
const inMonth = (data, month) => ({ ...data, summary: { ...data.summary, creditMonth: month } });
/** { January: 36 }: the months that have money. */
const savedByMonth = (data) => Object.fromEntries(buildMonths(data.entries).filter((m) => m.saved).map((m) => [m.name, m.saved]));

test("money shows at once in the month it is saved in, whichever day is clicked", () => {
  // The server says January while it is still December
  let data = inMonth({ ...yearData(), entries: fullYear(2027) }, "2027-01");
  data = withDaySaved(withDaySaved(data, 36, true), 300, true);
  assert.deepEqual(savedByMonth(data), { January: 336 });
  data = withDaySaved(inMonth(data, "2027-02"), 5, true);
  assert.deepEqual(savedByMonth(data), { January: 336, February: 5 });
  // Unchecked in February: out of the month it counted in
  assert.deepEqual(savedByMonth(withDaySaved(data, 36, false)), { January: 300, February: 5 });
});

test("months include additional and Extra Savings money, each part in its own month", () => {
  const credits = [{ type: "extra", month: "2027-01", amount: 20 }, { type: "additional", month: "2027-02", amount: 7 }];
  let data = inMonth({ ...yearData(), entries: fullYear(2027) }, "2027-03");
  data = withEntry(data, { ...data.entries[49], extraAmount: 20, additionalAmount: 7, credits });
  assert.deepEqual(savedByMonth(data), { January: 20, February: 7 });
  const ticked = withDaySaved(data, 50, true);
  assert.deepEqual(savedByMonth(ticked), { January: 20, February: 7, March: 30 });
  assert.deepEqual(savedByMonth(withDaySaved(ticked, 50, false)), { February: 7 }, "only the additional amount stays");
});

test("a month outside the challenge is listed only when it has money", () => {
  const year = { ...yearData(), entries: fullYear(2027) };
  const late = buildMonths(withDaySaved(inMonth(year, "2028-01"), 365, true).entries);
  assert.equal(late.length, 13);
  assert.deepEqual(late[12], { key: "2028-01", name: "January 2028", firstDay: null, saved: 365 });
  const early = buildMonths(withDaySaved(inMonth(challengeFrom("2027-02-01", 334, "2027-01-10"), "2027-01"), 1, true).entries);
  assert.deepEqual([early.length, early[0].name, early[0].firstDay, early[0].saved, early[1].name], [12, "January", null, 1, "February"]);
});

test("an API from before monthly credits is refused, instead of crashing the page", () => {
  const current = yearData();
  // What commit 57b7dbd answered: the same, without credits and creditMonth
  const old = {
    ...current,
    entries: current.entries.map(({ credits: _, ...entry }) => entry),
    summary: { ...current.summary, creditMonth: undefined },
  };
  assert.throws(() => buildMonths(old.entries), /Cannot destructure property 'month'/, "the crash in production");
  assert.throws(() => requireCredits(old), OutdatedApiError);
  assert.throws(() => requireCredits({ entry: old.entries[0], summary: old.summary }), OutdatedApiError);
  assert.throws(() => requireCredits({ ...current, summary: old.summary }), OutdatedApiError);

  // Days without money have an empty list: that is a normal answer
  assert.equal(requireCredits(current), current);
  const one = { entry: current.entries[0], summary: current.summary };
  assert.equal(requireCredits(one), one);
  const deposit = { balance: 5, transaction: {} };
  assert.equal(requireCredits(deposit), deposit, "answers without a day");
});

test("the month line, in the chosen currency", () => {
  const line = (currency) => describeMonth({ name: "March", saved: 2325 }, (amount) => formatMoney(amount, currency));
  assert.deepEqual(["INR", "USD"].map(line), ["March — ₹2,325 saved", "March — $2,325 saved"]);
});

test("currencies: the same number with another symbol, rupees by default", () => {
  const plain = (text) => text.replace(/\u00a0/g, " ");
  assert.deepEqual(["INR", "USD", "EUR", "GBP", "AED"].map((code) => plain(formatMoney(66795, code))), ["₹66,795", "$66,795", "€66,795", "£66,795", "AED 66,795"]);
  assert.equal(formatMoney(7), "₹7");
  assert.equal(CURRENCIES[0].code, "INR");
  for (const { code } of CURRENCIES) assert.equal(formatMoney(1234567, code).replace(/\D/g, ""), "1234567", code);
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
    day: i + 1, amount: i + 1, saved: false, extraAmount: 0, additionalAmount: 0, credits: [],
    date: new Date(Date.UTC(year, 0, i + 1)).toISOString().slice(0, 10),
  }));
};

test("months: first days and leap years", () => {
  for (const [year, march1] of [[2027, 60], [2028, 61]]) {
    const months = buildMonths(fullYear(year));
    assert.equal(months.length, 12);
    assert.deepEqual([months[0].firstDay, months[1].firstDay, months[2].firstDay], [1, 32, march1]);
  }
});

test("the month opened first is the current one in India, or January", () => {
  assert.equal(currentMonth(buildMonths(fullYear(2027)), "2027-03-01"), 2);
  assert.equal(currentMonth(buildMonths(fullYear(2028)), "2027-03-01"), 0);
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

test("asking for a code never claims one was sent to a confirmed address", () => {
  assert.equal(codeSentMessage({ emailVerified: false }), "Code sent. Check your email.");
  assert.equal(codeSentMessage({ emailVerified: true }), "Your email is already confirmed.");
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

/* Custom start dates */

/** A challenge's entries from any first day, `saved` by date. */
const challengeFrom = (start, days, today, saved = []) => ({
  year: Number(start.slice(0, 4)),
  entries: Array.from({ length: days }, (_, i) => {
    const date = new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10);
    const isSaved = saved.includes(date);
    return { day: i + 1, date, amount: i + 1, saved: isSaved, savedAt: null, contributionAmount: isSaved ? i + 1 : 0, extraAmount: 0, outstandingAmount: isSaved ? 0 : i + 1, additionalAmount: 0, credits: [] };
  }),
  summary: { targetAmount: (days * (days + 1)) / 2, today, creditMonth: today.slice(0, 7) },
});

test("months of a challenge that starts later in the year run to December", () => {
  const months = buildMonths(challengeFrom("2027-01-20", 346, "2027-01-20").entries);
  assert.equal(months.length, 12);
  assert.deepEqual([months[0].name, months[0].firstDay], ["January", 1]);
  assert.deepEqual([months[1].name, months[1].firstDay], ["February", 13]);
  assert.deepEqual([months[11].name, months[11].firstDay], ["December", 316]);
  const february = buildMonths(challengeFrom("2027-02-01", 334, "2027-02-01").entries);
  assert.deepEqual([february.length, february[0].name, february[0].firstDay], [11, "February", 1]);
});

test("saved in December for next year: counted in January, never pending", () => {
  let data = inMonth(challengeFrom("2027-01-01", 365, "2026-12-30"), "2027-01");
  for (const day of [1, 2, 32]) data = withDaySaved(data, day, true);
  assert.deepEqual(savedByMonth(data), { January: 35 });
  assert.equal(describePending(data), null);
  const later = { ...data, summary: { ...data.summary, today: "2027-01-05" } };
  assert.deepEqual(describePending(later), { title: "2 Days Pending", ranges: ["January 3 – January 4"], more: 0 });
});

test("the chart's numbers are plain; every other amount has the chosen currency", () => {
  const root = new URL("../", import.meta.url);
  const files = readdirSync(root, { recursive: true }).map((f) => f.replaceAll("\\", "/")).filter((f) => /\.jsx?$/.test(f) && !f.endsWith(".test.js"));
  const using = (pattern) => files.filter((f) => pattern.test(readFileSync(new URL(f, root), "utf8")));
  assert.ok(files.length > 30);
  assert.deepEqual(using(/formatAmount\(/), ["components/SavingsCell.jsx"]);
  assert.deepEqual(using(/useMoney\(\)/).filter((f) => /Cell|Chart|AnotherDay/.test(f)), []);
  for (const name of ["SavingsSummary", "MonthNav", "OutstandingBar", "OutstandingSheet", "DayFigures", "SavingsHeader", "ExtraSavingsSheet", "ExtraSavingsForms", "SavingsHistorySheet", "AdditionalSheet", "YearSelect"]) {
    assert.ok(using(/useMoney\(\)/).includes(`components/${name}.jsx`), name);
  }
  // No symbol is written by hand
  assert.deepEqual(using(/\bRs\b|[₹€£]\{|>[₹€£]/), []);
});

test("the setup screen's end date, first suggestion and limits", () => {
  for (const [start, end] of [["2027-01-01", "2027-12-31"], ["2027-02-01", "2027-12-31"], ["2027-01-20", "2027-12-31"], ["2028-02-29", "2028-12-31"]]) {
    assert.equal(endDateOf(start), end);
  }
  const plan = { startDate: null, minStartDate: "2027-01-01", maxStartDate: "2100-12-31" };
  assert.equal(suggestedStart({ today: "2026-12-30", plan }), "2027-01-01");
  assert.equal(suggestedStart({ today: "2027-01-20", plan }), "2027-01-20");
  assert.equal(suggestedStart({ today: "2027-01-20", plan: { ...plan, startDate: "2027-01-05" } }), "2027-01-05");
  assert.deepEqual(["", "2026-12-31", "2027-01-01", "2101-01-01"].map((d) => isAllowedStart(d, plan)), [false, false, true, false]);
  assert.equal(formatLongDate("2028-02-29", true), "February 29, 2028");
});

/* Pending days */

const pending = (...args) => describePending(challengeFrom(...args));

test("one missed day, and several in a row", () => {
  assert.deepEqual(pending("2027-01-20", 346, "2027-01-22", ["2027-01-20"]), { title: "1 Day Pending", ranges: ["January 21"], more: 0 });
  assert.deepEqual(pending("2027-01-20", 346, "2027-01-23", ["2027-01-20"]), { title: "2 Days Pending", ranges: ["January 21 – January 22"], more: 0 });
});

test("today and days ahead are never pending", () => {
  assert.equal(pending("2027-01-20", 346, "2027-01-20"), null);
  assert.equal(pending("2027-01-20", 346, "2027-01-19"), null);
  assert.equal(pending("2027-01-20", 346, "2027-01-21", ["2027-01-20"]), null);
  assert.equal(pendingDays(challengeFrom("2027-01-20", 346, "2027-01-25")).length, 5);
});

test("days that aren't in a row are listed apart, and a long list is cut", () => {
  assert.deepEqual(
    pending("2027-01-01", 365, "2027-01-10", ["2027-01-01", "2027-01-03", "2027-01-04", "2027-01-07"]),
    { title: "5 Days Pending", ranges: ["January 2", "January 5 – January 6", "January 8 – January 9"], more: 0 }
  );
  const everyOther = Array.from({ length: 6 }, (_, i) => `2027-01-${String(i * 2 + 1).padStart(2, "0")}`);
  assert.deepEqual(pending("2027-01-01", 365, "2027-01-12", everyOther), { title: "5 Days Pending", ranges: ["January 2", "January 4", "January 6"], more: 2 });
});

test("ranges run across months, years and 29 February", () => {
  assert.deepEqual(pending("2027-01-30", 336, "2027-02-03").ranges, ["January 30 – February 2"]);
  assert.deepEqual(pending("2027-12-30", 2, "2028-01-03").ranges, ["December 30, 2027 – December 31, 2027"], "last year's, seen in January");
  assert.deepEqual(pending("2028-02-27", 309, "2028-03-02"), { title: "4 Days Pending", ranges: ["February 27 – March 1"], more: 0 });
  assert.deepEqual(pending("2028-02-27", 309, "2028-03-02", ["2028-02-29"]).ranges, ["February 27 – February 28", "March 1"]);
});

test("saving a pending day updates it at once; unsaving brings it back; money alone doesn't", () => {
  const data = challengeFrom("2027-01-20", 346, "2027-01-24", ["2027-01-20"]);
  const middle = withDaySaved(data, 3, true);
  assert.deepEqual(describePending(middle), { title: "2 Days Pending", ranges: ["January 21", "January 23"], more: 0 });
  assert.equal(describePending(withDaySaved(withDaySaved(middle, 2, true), 4, true)), null);
  assert.deepEqual(describePending(withDaySaved(middle, 3, false)), describePending(data));
  const partly = withEntry(data, { ...data.entries[1], extraAmount: 1, outstandingAmount: 1 });
  assert.equal(describePending(partly).title, "3 Days Pending");
});
