/** Which month money counts in (when it was recorded), and the currency setting. */
const { test, before, after, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const { createHarness, base } = require("./harness");
const c = require("../../src/services/savings/challenge");

const h = createHarness();
let n = 0;
const newUser = async (start = "2027-01-01") => {
  const key = `month${(n += 1)}`;
  await h.makeUser(key, "user", start);
  return key;
};
/** Moves the server's clock, stored timestamps included, and signs in again. */
const at = (time) => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: new Date(time) });
  const { generateAccessToken } = require("../../src/utils/jwt");
  for (const [key, user] of Object.entries(h.users)) {
    user.token = generateAccessToken({ id: user.id, email: `${key}@example.test`, role: "user" });
  }
};
const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
};
const sumMonths = (entries) => {
  const months = {};
  for (const { month, amount } of entries.flatMap((entry) => entry.credits)) months[month] = (months[month] ?? 0) + amount;
  return months;
};
/** { "2027-01": 36 }; also checks that no money is lost or counted twice. */
const months = async (who, year = 2027) => {
  const { entries, summary } = ok(await h.year(who, year));
  const result = sumMonths(entries);
  assert.equal(Object.values(result).reduce((sum, x) => sum + x, 0), summary.savedAmount + summary.additionalAmount);
  return result;
};
const save = async (who, day, saved = true, year = 2027) => ok(await h.put(who, year, day, { saved }));
const setCurrency = (who, body) => request(h.app).put(`${base}/currency`).set(h.auth(who)).send(body);

before(() => h.start());
after(() => h.stop());
afterEach(() => mock.timers.reset());

test("the rule: the month it was recorded in; before the challenge's year, its first month", () => {
  for (const [date, year, start, month] of [
    ["2026-12-30", 2027, null, "2027-01"], ["2026-03-01", 2027, "2027-01-01", "2027-01"], ["2026-12-31", 2027, "2027-02-01", "2027-02"],
    ["2027-01-01", 2027, null, "2027-01"], ["2027-02-10", 2027, "2027-01-20", "2027-02"], ["2028-02-29", 2028, "2027-01-20", "2028-02"],
    ["2027-01-10", 2027, "2027-02-01", "2027-01"], ["2028-01-03", 2027, null, "2028-01"], ["2027-12-31", 2028, "2027-06-01", "2028-01"],
  ]) assert.equal(c.creditMonth(date, year, start), month, `${date} ${year} ${start}`);
  assert.deepEqual(["2026-12-31T18:29:59Z", "2026-12-31T18:30:00Z"].map(c.indiaDate), ["2026-12-31", "2027-01-01"]);
});

test("December, January and February savings count in January, January and February, whatever the day", async () => {
  at("2026-12-30T06:00:00Z");
  const a = await newUser();
  at("2026-12-30T06:00:00Z");
  const first = await save(a, 36); // 5 February
  assert.deepEqual(first.entry.credits, [{ type: "contribution", month: "2027-01", amount: 36 }]);
  assert.equal(first.summary.creditMonth, "2027-01");
  assert.deepEqual(await months(a), { "2027-01": 36 });

  at("2027-01-15T06:00:00Z");
  await save(a, 300); // October
  assert.deepEqual(await months(a), { "2027-01": 336 });

  at("2027-02-10T06:00:00Z");
  await save(a, 5); // January
  await save(a, 41);
  assert.deepEqual(await months(a), { "2027-01": 336, "2027-02": 46 });

  // Both dates are kept, and the real time isn't moved to January
  assert.deepEqual(ok(await h.history(a, 2027)).items.map((i) => [i.date, i.at]), [
    ["2027-02-10", "2027-02-10T06:00:00.000Z"], ["2027-01-05", "2027-02-10T06:00:00.000Z"],
    ["2027-10-27", "2027-01-15T06:00:00.000Z"], ["2027-02-05", "2026-12-30T06:00:00.000Z"],
  ]);
  const stored = await h.Entry.findOne({ user: h.users[a].id, day: 36 }).lean();
  assert.deepEqual([stored.date, stored.savedAt.toISOString(), "credits" in stored], ["2027-02-05", "2026-12-30T06:00:00.000Z", false]);
});

test("the month changes at midnight in India", async () => {
  at("2027-01-31T18:29:59Z");
  const a = await newUser();
  await save(a, 1);
  at("2027-01-31T18:30:00Z");
  await save(a, 2);
  assert.deepEqual(await months(a), { "2027-01": 1, "2027-02": 2 });
});

test("unchecking takes the money out of the month it counted in; checking again counts now", async () => {
  at("2027-01-15T06:00:00Z");
  const a = await newUser();
  await save(a, 10);
  await save(a, 20);
  at("2027-02-10T06:00:00Z");
  await save(a, 10, false);
  assert.deepEqual(await months(a), { "2027-01": 20 });
  await save(a, 10);
  assert.deepEqual(await months(a), { "2027-01": 20, "2027-02": 10 });
});

test("additional amounts each count in their own month, and a reversal undoes exactly that one", async () => {
  at("2027-01-15T06:00:00Z");
  const a = await newUser();
  await save(a, 10);
  const january = ok(await h.add(a, 2027, 10, 100), 201);
  assert.deepEqual(january.entry.credits.map((x) => [x.type, x.month, x.amount]), [["contribution", "2027-01", 10], ["additional", "2027-01", 100]]);
  at("2027-02-10T06:00:00Z");
  ok(await h.add(a, 2027, 10, 7), 201);
  assert.deepEqual(await months(a), { "2027-01": 110, "2027-02": 7 });
  await save(a, 10, false); // the additional amounts stay
  assert.deepEqual(await months(a), { "2027-01": 100, "2027-02": 7 });
  const undone = ok(await h.undoAdd(a, january.transaction.id), 201);
  assert.deepEqual(undone.entry.credits, [{ type: "additional", month: "2027-02", amount: 7 }]);
  assert.deepEqual(await months(a), { "2027-02": 7 });
});

test("Extra Savings count when used for a day, not when put aside", async () => {
  at("2026-12-30T06:00:00Z");
  const a = await newUser();
  at("2026-12-30T06:00:00Z");
  ok(await h.deposit(a, 100), 201);
  assert.deepEqual(await months(a), {});
  at("2027-01-15T06:00:00Z");
  ok(await h.allocate(a, 2027, 50, 20), 201);
  at("2027-02-10T06:00:00Z");
  const second = ok(await h.allocate(a, 2027, 50, 5), 201);
  assert.deepEqual(await months(a), { "2027-01": 20, "2027-02": 5 });
  ok(await h.reverse(a, second.transaction.id), 201);
  assert.deepEqual(await months(a), { "2027-01": 20 });
  at("2027-03-05T06:00:00Z");
  await save(a, 50); // the missing 30 are new money
  assert.deepEqual(await months(a), { "2027-01": 20, "2027-03": 30 });
  await save(a, 50, false);
  assert.deepEqual(await months(a), {});
  assert.equal(ok(await h.extra(a)).balance, 100);
});

test("caught up after the year has ended: in the month it happened, still in that challenge", async () => {
  at("2028-01-03T06:00:00Z");
  const a = await newUser();
  await save(a, 365);
  await save(a, 3, true, 2028);
  assert.deepEqual(await months(a), { "2028-01": 365 });
  assert.deepEqual(await months(a, 2028), { "2028-01": 3 });
});

test("pending days still go by the challenge date", async () => {
  at("2027-01-10T06:00:00Z");
  const a = await newUser();
  await save(a, 40);
  assert.equal(ok(await h.year(a, 2027)).summary.outstandingDays, 10);
  await save(a, 4);
  assert.equal(ok(await h.year(a, 2027)).summary.outstandingDays, 9);
});

test("every answer with a day says in which month its money counts: the page needs it", async () => {
  const a = await newUser();
  const check = ({ entries, entry, summary }) => {
    for (const day of entries ?? [entry]) assert.ok(Array.isArray(day.credits), `day ${day.day}`);
    assert.match(summary.creditMonth, /^\d{4}-\d{2}$/);
  };
  check(ok(await h.year(a, 2027)));
  check(ok(await h.put(a, 2027, 1, { saved: true })));
  const added = ok(await h.add(a, 2027, 1, 5), 201);
  check(added);
  check(ok(await h.undoAdd(a, added.transaction.id), 201));
  check(ok(await h.put(a, 2027, 1, { saved: false })));
  ok(await h.deposit(a, 9), 201);
  const used = ok(await h.allocate(a, 2027, 20, 9), 201);
  check(used);
  check(ok(await h.reverse(a, used.transaction.id), 201));
});

test("records from before: counted by their stored time, and never rewritten", async () => {
  const a = await newUser(null);
  const user = h.users[a].id;
  const savedAt = new Date("2027-02-03T06:00:00Z");
  await h.Entry.collection.insertOne({ user: new (require("mongoose").Types.ObjectId)(user), challenge: "daily-savings-2027", day: 20, date: "2027-01-20", amount: 20, saved: true, savedAt, lastChangedAt: savedAt, version: 1 });
  const stored = await h.Entry.find({ user }).lean();
  assert.deepEqual(await months(a), { "2027-02": 20 });
  assert.equal(ok(await h.years(a)).currency, "INR");
  ok(await setCurrency(a, { currency: "EUR" }));
  assert.deepEqual(await h.Entry.find({ user }).lean(), stored);
});

test("currency: rupees by default, kept per user, and no amount changes", async () => {
  const [a, b] = [await newUser(), await newUser()];
  await save(a, 7);
  ok(await h.add(a, 2027, 7, 50), 201);
  ok(await h.deposit(a, 9), 201);
  assert.equal(ok(await h.years(a)).currency, "INR");
  const records = async () => Promise.all([h.Entry, h.Event, h.Account, h.Tx, h.Plan].map((model) => model.find({ user: h.users[a].id }).lean()));
  const [data, year] = [await records(), ok(await h.year(a, 2027))];

  for (const currency of ["USD", "EUR", "GBP", "AED"]) {
    assert.deepEqual(ok(await setCurrency(a, { currency })), { currency });
    assert.equal(ok(await h.years(a)).currency, currency, "any later session gets it");
  }
  assert.deepEqual(await records(), data);
  assert.deepEqual(ok(await h.year(a, 2027)), year);
  assert.equal(ok(await h.years(b)).currency, "INR");
});

test("currency: only the supported codes, only for the signed-in user", async () => {
  const a = await newUser();
  for (const body of [{}, [], { currency: "XYZ" }, { currency: "usd" }, { currency: null }, { currency: { $gt: "" } }, { currency: "USD", user: "x" }]) {
    ok(await setCurrency(a, body), 400);
  }
  ok(await request(h.app).put(`${base}/currency`).send({ currency: "USD" }), 401);
  assert.equal(ok(await h.years(a)).currency, "INR");
});
