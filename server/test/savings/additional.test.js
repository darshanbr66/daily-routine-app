/** Several transactions for one day, and outstanding amounts. */
const { test, before, after, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const mongoose = require("mongoose");

const { createHarness, base } = require("./harness");
const challenge = require("../../src/services/savings/challenge");

const h = createHarness();
let n = 0;
const newUser = async (role) => {
  const key = `add${(n += 1)}`;
  await h.makeUser(key, role);
  return key;
};
const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
};
const savedDay = async (year, day) => {
  const who = await newUser();
  ok(await h.put(who, year, day, { saved: true }));
  return who;
};

const { indiaNow } = challenge;
const originalCreate = {};
/** Services ask challenge.indiaNow() what day it is. */
const setToday = (date) => {
  const today = indiaNow(new Date(`${date}T12:00:00+05:30`));
  challenge.indiaNow = () => today;
};

before(() => h.start());
after(() => h.stop());
afterEach(() => {
  challenge.indiaNow = indiaNow;
  if (originalCreate.fn) h.Event.create = originalCreate.fn;
});

/** Straight from the collections: each day's figures match its records. */
const audit = async (who) => {
  const user = h.users[who].id;
  const [entries, events, account, ledger] = await Promise.all([
    h.Entry.find({ user }).lean(), h.Event.find({ user }).sort({ version: 1 }).lean(),
    h.Account.findOne({ user }).lean(), h.Tx.find({ user }).lean(),
  ]);
  for (const e of entries) {
    const mine = events.filter((x) => x.challenge === e.challenge && x.day === e.day);
    const signed = mine.map((x) => ({ additional: x.amount, additional_reversed: -x.amount })[x.action] ?? 0);
    assert.equal(e.additionalAmount ?? 0, signed.reduce((a, b) => a + b, 0));
    assert.ok((e.additionalAmount ?? 0) >= 0);
    assert.equal(e.amount, e.day, "the target never changes");
    const lastTick = mine.filter((x) => ["saved", "unsaved"].includes(x.action)).at(-1);
    assert.equal(e.saved, lastTick?.action === "saved");
    const year = challenge.yearOfChallenge(e.challenge);
    const { entry, transactions, totalAmount } = ok(await h.day(who, year, e.day));
    assert.equal(entry.contributionAmount + entry.extraAmount + entry.outstandingAmount, entry.amount);
    assert.equal(totalAmount, entry.contributionAmount + entry.extraAmount + entry.additionalAmount);
    assert.equal(transactions.reduce((a, t) => a + t.amount, 0), totalAmount);
  }
  const reversed = events.filter((x) => x.reverses).map((x) => String(x.reverses));
  assert.equal(new Set(reversed).size, reversed.length, "reversed once");
  const deposits = ledger.filter((t) => t.type === "deposit" && !ledger.some((r) => r.reverses?.some((id) => id.equals(t._id))));
  const inDays = entries.reduce((sum, e) => sum + (e.extraAmount ?? 0), 0);
  assert.equal((account?.balance ?? 0) + inDays, deposits.reduce((sum, t) => sum + t.amount, 0), "no rupee twice");
  return { entries, events };
};

test("routes need a signed-in user", async () => {
  for (const [method, path] of [
    ["get", "/years/2027/entries/1"], ["post", "/years/2027/entries/1/additional"], ["post", `/additional/${"a".repeat(24)}/reversal`],
  ]) ok(await request(h.app)[method](base + path), 401);
});

test("second and third transactions stay separate and add up; the target stays", async () => {
  const a = await savedDay(2027, 5);
  const second = ok(await h.add(a, 2027, 5, 20), 201);
  assert.deepEqual([second.transaction.type, second.transaction.amount], ["additional", 20]);
  const third = ok(await h.add(a, 2027, 5, 20), 201); // the same amount again, on purpose
  assert.deepEqual(
    [third.entry.amount, third.entry.saved, third.entry.contributionAmount, third.entry.additionalAmount, third.entry.outstandingAmount],
    [5, true, 5, 40, 0]
  );
  // The challenge counts its target only
  assert.deepEqual([third.summary.savedAmount, third.summary.savedDays, third.summary.additionalAmount], [5, 1, 40]);
  assert.equal(third.summary.remainingAmount, 66795 - 5);

  const day = ok(await h.day(a, 2027, 5));
  assert.deepEqual(day.transactions.map((t) => [t.type, t.source, t.amount]), [
    ["contribution", "outside", 5], ["additional", "outside", 20], ["additional", "outside", 20],
  ]);
  assert.equal(new Set(day.transactions.map((t) => t.id)).size, 3);
  assert.equal(day.totalAmount, 45);
  const { items } = ok(await h.history(a, 2027, { day: 5 }));
  assert.deepEqual(items.map((i) => [i.action, i.amount, i.reversed]), [["additional", 20, false], ["additional", 20, false], ["saved", 5, false]]);
  assert.equal(ok(await h.history(a, 2027, { action: "additional" })).items.length, 2);

  // The full year reports the same as the write did
  const year = ok(await h.year(a, 2027));
  assert.deepEqual(year.summary, third.summary);
  assert.deepEqual(year.entries[4], third.entry);
  assert.deepEqual(ok(await h.years(a)).years, [{ year: 2027, ...third.summary }]);
  await audit(a);
});

test("asking to save a saved day again still changes nothing", async () => {
  const a = await savedDay(2027, 5);
  ok(await h.add(a, 2027, 5, 3), 201);
  const before = await audit(a);
  ok(await h.put(a, 2027, 5, { saved: true }));
  assert.deepEqual(await audit(a), before);
});

test("an unsaved or partly funded day takes no additional amount", async () => {
  const a = await newUser();
  ok(await h.add(a, 2027, 7, 10), 409);
  ok(await h.deposit(a, 10), 201);
  ok(await h.allocate(a, 2027, 7, 4), 201);
  ok(await h.add(a, 2027, 7, 10), 409);
  assert.equal((await audit(a)).events.length, 0);
});

test("a day filled from Extra Savings can have additional amounts, from new money", async () => {
  const a = await newUser();
  ok(await h.deposit(a, 12), 201);
  ok(await h.allocate(a, 2027, 7, 3), 201);
  ok(await h.allocate(a, 2027, 7, 4), 201);
  ok(await h.add(a, 2027, 7, 100), 201);
  const day = ok(await h.day(a, 2027, 7));
  assert.deepEqual(day.transactions.map((t) => [t.type, t.source, t.amount]), [
    ["allocation", "extra_savings", 3], ["allocation", "extra_savings", 4], ["additional", "outside", 100],
  ]);
  assert.equal(ok(await h.extra(a)).balance, 5);
  await audit(a);
});

test("duplicate submissions are recorded once, simultaneous ones included", async () => {
  const a = await savedDay(2027, 5);
  const key = h.newKey();
  const results = await Promise.all(Array.from({ length: 8 }, () => h.add(a, 2027, 5, 50, key)));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 200 && r.headers["idempotent-replayed"] === "true").length, 7);
  assert.equal(new Set(results.map((r) => r.body.data.transaction.id)).size, 1);
  ok(await h.add(a, 2027, 5, 51, key), 422);
  ok(await h.put(a, 2027, 6, { saved: true }));
  ok(await h.add(a, 2027, 6, 50, key), 422);
  ok(await h.put(a, 2028, 5, { saved: true }));
  ok(await h.add(a, 2028, 5, 50, key), 422);
  assert.equal(ok(await h.day(a, 2027, 5)).totalAmount, 55);
  await audit(a);
});

test("simultaneous different additions are all kept", async () => {
  const a = await savedDay(2027, 9);
  (await Promise.all(Array.from({ length: 8 }, (_, i) => h.add(a, 2027, 9, i + 1)))).forEach((r) => ok(r, 201));
  assert.equal(ok(await h.day(a, 2027, 9)).entry.additionalAmount, 36);
  await audit(a);
});

test("a reversal keeps the original, works once and never goes below zero", async () => {
  const a = await savedDay(2027, 5);
  const first = ok(await h.add(a, 2027, 5, 500), 201).transaction.id;
  ok(await h.add(a, 2027, 5, 50), 201);
  const results = await Promise.all(Array.from({ length: 6 }, () => h.undoAdd(a, first)));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 5);

  const day = ok(await h.day(a, 2027, 5));
  assert.deepEqual([day.entry.saved, day.entry.additionalAmount, day.totalAmount], [true, 50, 55]);
  const { items } = ok(await h.history(a, 2027));
  assert.deepEqual(items.map((i) => [i.action, i.amount, i.reversed]), [
    ["additional_reversed", 500, false], ["additional", 50, false], ["additional", 500, true], ["saved", 5, false],
  ]);
  ok(await h.undoAdd(a, items[0].id), 404); // a reversal
  ok(await h.undoAdd(a, items.at(-1).id), 404); // a tick: untick instead
  ok(await h.undoAdd(a, "a".repeat(24)), 404);
  ok(await h.undoAdd(a, "bad"), 400);
  await audit(a);
});

test("unsaving returns the target only; additional amounts stay until reversed", async () => {
  const a = await newUser();
  ok(await h.deposit(a, 2), 201);
  ok(await h.allocate(a, 2027, 5, 2), 201);
  ok(await h.put(a, 2027, 5, { saved: true }));
  const { transaction } = ok(await h.add(a, 2027, 5, 30), 201);

  const off = ok(await h.put(a, 2027, 5, { saved: false }));
  assert.equal(off.returnedToExtra, 2);
  assert.deepEqual([off.entry.saved, off.entry.outstandingAmount, off.entry.additionalAmount], [false, 5, 30]);
  assert.deepEqual([off.summary.savedAmount, off.summary.additionalAmount], [0, 30]);
  assert.equal(ok(await h.years(a)).years[0].additionalAmount, 30);
  await audit(a);

  ok(await h.undoAdd(a, transaction.id), 201);
  assert.equal(ok(await h.years(a)).years.length, 0);
  ok(await h.put(a, 2027, 5, { saved: true }));
  assert.equal(ok(await h.day(a, 2027, 5)).totalAmount, 5);
  await audit(a);
});

test("invalid amounts, keys, days and extra fields are refused", async () => {
  const a = await savedDay(2027, 5);
  for (const amount of [0, -5, 1.5, "10", null, undefined, true, [5], { $gt: 0 }, 10_000_001]) ok(await h.add(a, 2027, 5, amount), 400);
  const post = (body, key) => {
    const req = request(h.app).post(`${base}/years/2027/entries/5/additional`).set(h.auth(a));
    return (key ? req.set("Idempotency-Key", key) : req).send(body);
  };
  ok(await post({ amount: 5 }), 400);
  ok(await post({ amount: 5 }, "short"), 400);
  for (const field of ["user", "day", "at", "saved"]) ok(await post({ amount: 5, [field]: 1 }, h.newKey()), 400);
  ok(await h.add(a, 2027, 366, 5), 400);
  ok(await h.day(a, 2027, 366), 400);
  ok(await h.day(a, 2026, 1), 400);
  assert.equal((await audit(a)).events.length, 1);
});

test("users can't see, add to or reverse each other's days, admins included", async () => {
  const a = await savedDay(2027, 5);
  const { transaction } = ok(await h.add(a, 2027, 5, 30), 201);
  for (const other of [await newUser(), await newUser("admin")]) {
    assert.deepEqual(ok(await h.day(other, 2027, 5)).transactions, []);
    ok(await h.add(other, 2027, 5, 1), 409);
    ok(await h.undoAdd(other, transaction.id), 404);
  }
  assert.equal(ok(await h.day(a, 2027, 5)).totalAmount, 35);
});

test("a failed record rolls the day back", async () => {
  const a = await savedDay(2027, 5);
  const { transaction } = ok(await h.add(a, 2027, 5, 30), 201);
  const before = await audit(a);
  originalCreate.fn = h.Event.create;
  h.Event.create = async () => { throw new Error("simulated failure"); };
  ok(await h.add(a, 2027, 5, 9), 500);
  ok(await h.undoAdd(a, transaction.id), 500);
  h.Event.create = originalCreate.fn;
  assert.deepEqual(await audit(a), before);
});

test("the example: day 7 stays outstanding, day 8 keeps its target, Extra Savings pays later", async () => {
  setToday("2027-01-07");
  const a = await newUser();
  for (const day of [1, 2, 3, 4, 5, 6]) ok(await h.put(a, 2027, day, { saved: true }));
  let data = ok(await h.year(a, 2027));
  const figures = (e) => [e.amount, e.contributionAmount, e.extraAmount, e.outstandingAmount, e.saved];
  assert.deepEqual(figures(data.entries[6]), [7, 0, 0, 7, false]);
  assert.deepEqual([data.summary.outstandingAmount, data.summary.outstandingDays, data.summary.today], [7, 1, "2027-01-07"]);

  // The next day adds its own 8, and only that
  setToday("2027-01-08");
  data = ok(await h.year(a, 2027));
  assert.deepEqual(figures(data.entries[7]), [8, 0, 0, 8, false]);
  assert.deepEqual([data.summary.outstandingAmount, data.summary.outstandingDays], [15, 2]);

  // Money kept aside pays part of day 7, and the rest later
  ok(await h.deposit(a, 5), 201);
  const part = ok(await h.allocate(a, 2027, 7, 5), 201);
  assert.deepEqual(figures(part.entry), [7, 0, 5, 2, false]);
  assert.deepEqual([part.balance, part.summary.outstandingAmount, part.summary.outstandingDays], [0, 10, 2]);
  assert.deepEqual([part.transaction.source, part.transaction.destination, part.transaction.day], ["extra_savings", "day", 7]);
  ok(await h.allocate(a, 2027, 7, 2), 409); // nothing left to use

  setToday("2027-02-01");
  ok(await h.deposit(a, 50), 201);
  const rest = ok(await h.allocate(a, 2027, 7, 2), 201);
  assert.deepEqual(figures(rest.entry), [7, 0, 7, 0, true]);
  assert.deepEqual([rest.balance, rest.summary.outstandingAmount, rest.summary.outstandingDays], [48, 528 - 28, 25]);
  assert.deepEqual(ok(await h.year(a, 2027)).summary, rest.summary);
  await audit(a);
});

test("additional money never hides an outstanding day; reversals bring one back", async () => {
  setToday("2027-01-03");
  const a = await savedDay(2027, 3);
  const added = ok(await h.add(a, 2027, 3, 1000), 201);
  assert.deepEqual([added.summary.outstandingAmount, added.summary.outstandingDays], [3, 2]);
  ok(await h.deposit(a, 1), 201);
  const { transaction } = ok(await h.allocate(a, 2027, 2, 1), 201);
  assert.equal(ok(await h.year(a, 2027)).summary.outstandingAmount, 2);
  assert.equal(ok(await h.reverse(a, transaction.id), 201).summary.outstandingAmount, 3);
  assert.equal(ok(await h.put(a, 2027, 3, { saved: false })).summary.outstandingAmount, 6);
  await audit(a);
});

test("outstanding across a leap day and the end of the year", async () => {
  const a = await newUser();
  const due = async (year) => {
    const { outstandingAmount, outstandingDays } = ok(await h.year(a, year)).summary;
    return [outstandingAmount, outstandingDays];
  };
  setToday("2028-02-29");
  ok(await h.put(a, 2028, 60, { saved: true })); // 29 February
  ok(await h.put(a, 2028, 61, { saved: true })); // ahead: not due, so no effect
  assert.deepEqual(await due(2028), [1770, 59]);
  assert.deepEqual(await due(2027), [66795, 365]);
  assert.deepEqual(await due(2029), [0, 0]);
  ok(await h.add(a, 2028, 60, 5), 201);
  assert.equal(ok(await h.history(a, 2028)).items[0].date, "2028-02-29");

  setToday("2028-12-31");
  assert.deepEqual(await due(2028), [67161 - 121, 364]);
  setToday("2029-01-01");
  assert.deepEqual(await due(2028), [67161 - 121, 364]);
  assert.deepEqual(await due(2029), [1, 1]);
  // Last year's days can still be paid
  ok(await h.deposit(a, 366), 201);
  const paid = ok(await h.allocate(a, 2028, 366, 366), 201);
  assert.deepEqual([paid.entry.saved, paid.summary.outstandingDays], [true, 363]);
});

test("every ledger line says where the money came from and went", async () => {
  const a = await newUser();
  const dep = ok(await h.deposit(a, 10), 201).transaction.id;
  const used = ok(await h.allocate(a, 2027, 20, 4), 201).transaction.id;
  ok(await h.reverse(a, used), 201);
  ok(await h.reverse(a, dep), 201);
  assert.deepEqual(ok(await h.ledger(a)).items.map((i) => [i.source, i.destination, i.day]), [
    ["extra_savings", "outside", null], ["day", "extra_savings", 20], ["extra_savings", "day", 20], ["outside", "extra_savings", null],
  ]);
});

test("days saved before this feature take additional amounts", async () => {
  const a = await newUser();
  const user = new mongoose.Types.ObjectId(h.users[a].id);
  const at = new Date();
  const old = { user, challenge: "daily-savings-2027", day: 9, date: "2027-01-09", amount: 9, version: 1 };
  await h.Entry.collection.insertOne({ ...old, saved: true, savedAt: at, lastChangedAt: at });
  await h.Event.collection.insertOne({ ...old, action: "saved", at });
  assert.equal(ok(await h.year(a, 2027)).entries[8].additionalAmount, 0);
  assert.equal(ok(await h.day(a, 2027, 9)).totalAmount, 9);
  assert.equal(ok(await h.add(a, 2027, 9, 1), 201).entry.additionalAmount, 1);
  assert.equal(ok(await h.put(a, 2027, 9, { saved: false })).returnedToExtra, 0);
  await audit(a);
});

test("everything at once stays consistent", async () => {
  const a = await newUser();
  ok(await h.deposit(a, 200), 201);
  for (let round = 0; round < 6; round += 1) {
    const { items } = ok(await h.history(a, 2027, { action: "additional", limit: 1 }));
    const results = await Promise.all([
      h.put(a, 2027, 30, { saved: true }), h.add(a, 2027, 30, 11), h.allocate(a, 2027, 30, 10),
      h.put(a, 2027, 30, { saved: round % 2 === 0 }), h.add(a, 2027, 30, 7),
      ...(items[0] ? [h.undoAdd(a, items[0].id)] : []),
    ]);
    results.forEach((r) => assert.ok([200, 201, 409].includes(r.status), JSON.stringify(r.body)));
    await audit(a);
  }
});
