/** Savings API on a replica set, through the real app. */
const { test, before, after, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const mongoose = require("mongoose");

const { createHarness, base } = require("./harness");

const h = createHarness();
let n = 0;
/** A new user for each test, so tests don't share progress. */
const newUser = async (role) => {
  const key = `user${(n += 1)}`;
  await h.makeUser(key, role);
  return key;
};
/** Nothing is due yet: these tests must not depend on the day they run. */
const TODAY = { year: 2026, day: 365, date: "2026-12-31", time: "09:00" };
require("../../src/services/savings/challenge").indiaNow = () => TODAY;
const NOTHING_DUE = { additionalAmount: 0, outstandingAmount: 0, outstandingDays: 0, today: TODAY.date };
const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
};
const stored = async (who) => ({
  entries: await h.Entry.find({ user: h.users[who].id }).lean(),
  events: await h.Event.find({ user: h.users[who].id }).sort({ version: 1 }).lean(),
});

before(() => h.start());
after(() => h.stop());

const originalCreate = {};
afterEach(() => {
  if (originalCreate.fn) h.Event.create = originalCreate.fn;
});

test("every route needs a signed-in user", async () => {
  for (const [method, path] of [
    ["get", "/years"], ["get", "/years/2027"], ["put", "/years/2027/entries/1"], ["get", "/years/2027/history"],
  ]) {
    ok(await request(h.app)[method](base + path), 401);
  }
});

test("a new year has every day unsaved, and reading writes nothing", async () => {
  const a = await newUser();
  for (const [year, days, target] of [[2027, 365, 66795], [2028, 366, 67161], [2100, 365, 66795]]) {
    const data = ok(await h.year(a, year));
    assert.equal(data.challenge, `daily-savings-${year}`);
    assert.equal(data.entries.length, days);
    assert.deepEqual(data.entries.at(-1), { day: days, date: `${year}-12-31`, amount: days, saved: false, savedAt: null, contributionAmount: 0, extraAmount: 0, outstandingAmount: days, additionalAmount: 0, credits: [] });
    assert.deepEqual(data.summary, {
      targetAmount: target, savedAmount: 0, remainingAmount: target, totalDays: days, savedDays: 0, percentage: 0, ...NOTHING_DUE, creditMonth: `${year}-01`,
    });
  }
  ok(await h.years(a));
  ok(await h.history(a, 2027));
  const db = await stored(a);
  assert.equal(db.entries.length + db.events.length, 0);
});

test("days can be saved in any order, including future dates", async () => {
  const a = await newUser();
  for (const day of [366, 60, 1]) ok(await h.put(a, 2028, day, { saved: true }));
  const data = ok(await h.year(a, 2028));
  assert.deepEqual(data.entries.filter((e) => e.saved).map((e) => e.date), ["2028-01-01", "2028-02-29", "2028-12-31"]);
  assert.equal(data.summary.savedAmount, 427);
  assert.equal(data.summary.remainingAmount, 67161 - 427);
  assert.equal(data.summary.savedDays, 3);
});

test("years are independent, and returning to a year loads its progress", async () => {
  const a = await newUser();
  ok(await h.put(a, 2027, 10, { saved: true }));
  const before2028 = ok(await h.year(a, 2028));
  assert.equal(before2028.summary.savedAmount, 0);
  assert.equal(ok(await h.history(a, 2028)).items.length, 0);

  ok(await h.put(a, 2028, 10, { saved: true }));
  ok(await h.put(a, 2028, 11, { saved: true }));
  ok(await h.put(a, 2028, 10, { saved: false }));

  const y2027 = ok(await h.year(a, 2027));
  assert.equal(y2027.entries[9].saved, true);
  assert.equal(y2027.summary.savedAmount, 10);
  assert.equal(ok(await h.history(a, 2027)).items.length, 1);

  const years = ok(await h.years(a));
  assert.deepEqual([years.minYear, years.maxYear], [2027, 2100]);
  assert.deepEqual(years.years.map((y) => [y.year, y.savedAmount]), [[2027, 10], [2028, 11]]);
});

test("save, unsave, save: state follows and all three changes stay in the history", async () => {
  const a = await newUser();
  const t0 = Date.now();
  const first = ok(await h.put(a, 2027, 45, { saved: true }));
  const second = ok(await h.put(a, 2027, 45, { saved: false }));
  assert.deepEqual(second.entry, { day: 45, date: "2027-02-14", amount: 45, saved: false, savedAt: null, contributionAmount: 0, extraAmount: 0, outstandingAmount: 45, additionalAmount: 0, credits: [] });
  assert.equal(second.summary.savedAmount, 0);
  const third = ok(await h.put(a, 2027, 45, { saved: true }));
  const t1 = Date.now();

  assert.ok(Date.parse(third.entry.savedAt) >= Date.parse(first.entry.savedAt));
  const { items } = ok(await h.history(a, 2027));
  assert.deepEqual(items.map((i) => i.action), ["saved", "unsaved", "saved"]);
  for (const item of items) {
    assert.match(item.at, /Z$/);
    assert.ok(Date.parse(item.at) >= t0 && Date.parse(item.at) <= t1, "server clock");
    assert.equal(item.amount, 45);
  }
  const db = await stored(a);
  assert.equal(db.entries.length, 1);
  assert.equal(db.entries[0].version, 3);
  assert.deepEqual(db.events.map((e) => e.version), [1, 2, 3]);
});

test("repeating a request changes and records nothing", async () => {
  const a = await newUser();
  ok(await h.put(a, 2027, 5, { saved: false })); // already unsaved
  assert.equal((await stored(a)).entries.length, 0);
  const first = ok(await h.put(a, 2027, 5, { saved: true }));
  const again = ok(await h.put(a, 2027, 5, { saved: true }));
  assert.deepEqual(again, first);
  assert.equal((await stored(a)).events.length, 1);
});

test("simultaneous requests for one day leave one entry and one record", async () => {
  const a = await newUser();
  const results = await Promise.all(Array.from({ length: 12 }, () => h.put(a, 2027, 7, { saved: true })));
  results.forEach((res) => ok(res));
  const db = await stored(a);
  assert.equal(db.entries.length, 1);
  assert.equal(db.events.length, 1);
});

test("simultaneous mixed requests keep state and history consistent", async () => {
  const a = await newUser();
  const results = await Promise.all(Array.from({ length: 16 }, (_, i) => h.put(a, 2027, 8, { saved: i % 2 === 0 })));
  results.forEach((res) => ok(res));
  const { entries, events } = await stored(a);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].version, events.length);
  events.forEach((e, i) => {
    assert.equal(e.version, i + 1);
    assert.equal(e.action, i % 2 === 0 ? "saved" : "unsaved"); // strictly alternating
  });
  assert.equal(entries[0].saved, events.at(-1).action === "saved");
});

test("simultaneous requests for different days are all kept", async () => {
  const a = await newUser();
  const days = Array.from({ length: 30 }, (_, i) => i + 1);
  (await Promise.all(days.map((d) => h.put(a, 2027, d, { saved: true })))).forEach((res) => ok(res));
  assert.equal(ok(await h.year(a, 2027)).summary.savedAmount, 465);
});

test("a failed audit write rolls the entry back", async () => {
  const a = await newUser();
  ok(await h.put(a, 2027, 3, { saved: true }));
  originalCreate.fn = h.Event.create;
  h.Event.create = async () => { throw new Error("audit write failed: internal detail"); };

  for (const [day, saved] of [[3, false], [4, true]]) {
    const res = await h.put(a, 2027, day, { saved });
    ok(res, 500);
    assert.doesNotMatch(res.body.message, /internal detail/);
  }
  h.Event.create = originalCreate.fn;

  const { entries, events } = await stored(a);
  assert.deepEqual(entries.map((e) => [e.day, e.saved, e.version]), [[3, true, 1]]);
  assert.equal(events.length, 1);
});

test("invalid years and days are refused", async () => {
  const a = await newUser();
  for (const year of ["2026", "2101", "27", "02027", "abcd", "2027.0", "-2027", "%202027"]) {
    ok(await h.year(a, year), 400);
    ok(await h.put(a, year, 1, { saved: true }), 400);
    ok(await h.history(a, year), 400);
  }
  for (const day of ["0", "366", "367", "-1", "1.5", "01", "1e2", "abc", "1000"]) {
    ok(await h.put(a, 2027, day, { saved: true }), 400);
  }
  ok(await h.put(a, 2028, 367, { saved: true }), 400);
  assert.equal((await stored(a)).entries.length, 0);
});

test("the body may contain only a true/false saved", async () => {
  const a = await newUser();
  const b = await newUser();
  for (const body of [
    {}, [], { saved: "true" }, { saved: 1 }, { saved: null }, { saved: { $ne: false } },
    { saved: true, amount: 9999 }, { saved: true, date: "2027-01-01" }, { saved: true, day: 2 },
    { saved: true, user: h.users[b].id }, { saved: true, savedAt: "2020-01-01T00:00:00Z" },
    { saved: true, challenge: "daily-savings-2030" },
  ]) {
    ok(await h.put(a, 2027, 1, body), 400);
  }
  ok(await request(h.app).put(`${base}/years/2027/entries/1`).set(h.auth(a)), 400); // no body
  assert.equal((await stored(a)).entries.length + (await stored(b)).entries.length, 0);
});

test("users never see or change each other's savings, admins included", async () => {
  const a = await newUser();
  const b = await newUser();
  const admin = await newUser("admin");
  ok(await h.put(a, 2027, 100, { saved: true }));
  for (const other of [b, admin]) {
    assert.equal(ok(await h.year(other, 2027)).summary.savedAmount, 0);
    assert.equal(ok(await h.years(other)).years.length, 0);
    assert.equal(ok(await h.history(other, 2027)).items.length, 0);
    ok(await h.put(other, 2027, 100, { saved: true }));
    ok(await h.put(other, 2027, 100, { saved: false }));
  }
  assert.equal(ok(await h.year(a, 2027)).summary.savedAmount, 100);
});

test("history is newest first, paginated and can be limited to a day", async () => {
  const a = await newUser();
  for (const day of [1, 2, 3, 2, 5]) {
    const isSaved = ok(await h.year(a, 2027)).entries[day - 1].saved;
    ok(await h.put(a, 2027, day, { saved: !isSaved }));
  }
  const seen = [];
  let cursor;
  let pages = 0;
  do {
    const page = ok(await h.history(a, 2027, { limit: 2, ...(cursor ? { cursor } : {}) }));
    seen.push(...page.items);
    cursor = page.nextCursor;
    pages += 1;
  } while (cursor);
  assert.equal(pages, 3);
  assert.deepEqual(seen.map((i) => i.day), [5, 2, 3, 2, 1]);
  assert.equal(new Set(seen.map((i) => i.id)).size, 5);

  const day2 = ok(await h.history(a, 2027, { day: 2 }));
  assert.deepEqual(day2.items.map((i) => i.action), ["unsaved", "saved"]);

  // By action, also across pages
  const savedOnly = ok(await h.history(a, 2027, { action: "saved", limit: 3 }));
  assert.deepEqual(savedOnly.items.map((i) => i.day), [5, 3, 2]);
  const rest = ok(await h.history(a, 2027, { action: "saved", limit: 3, cursor: savedOnly.nextCursor }));
  assert.deepEqual([rest.items.map((i) => i.day), rest.nextCursor], [[1], null]);
  assert.deepEqual(ok(await h.history(a, 2027, { action: "unsaved" })).items.map((i) => i.day), [2]);
  assert.equal(ok(await h.history(a, 2027, { action: "unsaved", day: 3 })).items.length, 0);

  for (const query of [{ action: "deleted" }, "action=saved&action=unsaved", { limit: 0 }, { limit: 101 }, { limit: "x" }, { day: 366 }, { cursor: "bad" }, "cursor=a&cursor=b", "day=1&day=2"]) {
    ok(await h.history(a, 2027, query), 400);
  }
  // Operators in the query string are just unknown parameters
  assert.equal(ok(await h.history(a, 2027, "day[$ne]=2")).items.length, 5);
});

test("records with the same timestamp are not lost between pages", async () => {
  const a = await newUser();
  const at = new Date();
  await h.Event.create(
    [1, 2, 3, 4, 5].map((day) => ({
      user: new mongoose.Types.ObjectId(h.users[a].id), challenge: "daily-savings-2027",
      day, date: `2027-01-0${day}`, amount: day, action: "saved", version: 1, at,
    }))
  );
  const p1 = ok(await h.history(a, 2027, { limit: 3 }));
  const p2 = ok(await h.history(a, 2027, { limit: 3, cursor: p1.nextCursor }));
  assert.equal(new Set([...p1.items, ...p2.items].map((i) => i.day)).size, 5);
  assert.equal(p2.nextCursor, null);
});

test("a finished year is 100%, and one rupee short is not", async () => {
  const a = await newUser();
  const { buildDays } = require("../../src/services/savings/challenge");
  const now = new Date();
  await h.Entry.insertMany(
    buildDays(2027).slice(1).map((d) => ({
      user: h.users[a].id, challenge: "daily-savings-2027", ...d, saved: true, savedAt: now, lastChangedAt: now, version: 1,
    }))
  );
  assert.equal(ok(await h.year(a, 2027)).summary.percentage, 99.9);
  const { summary } = ok(await h.put(a, 2027, 1, { saved: true }));
  assert.deepEqual([summary.percentage, summary.remainingAmount], [100, 0]);
});

test("writes are limited per user", async () => {
  const { WRITES_PER_MINUTE } = require("../../src/middleware/savings/rateLimit");
  const a = await newUser();
  const b = await newUser();
  let last;
  for (let i = 0; i <= WRITES_PER_MINUTE; i += 1) last = await h.put(a, 2027, 1, {});
  assert.equal(last.status, 429);
  ok(await h.put(b, 2027, 1, { saved: true }));
});
