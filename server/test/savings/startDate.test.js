/** The challenge's start date: choosing, changing, locking and existing users. */
const { test, before, after, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const { createHarness, base } = require("./harness");
const challenge = require("../../src/services/savings/challenge");

const h = createHarness();
const realNow = challenge.indiaNow;
const today = (date) => {
  challenge.indiaNow = () => realNow(new Date(`${date}T06:00:00Z`));
};
let n = 0;
const newUser = async (start = null) => {
  const key = `start${(n += 1)}`;
  await h.makeUser(key, "user", start);
  return key;
};
const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
};
const choose = (who, startDate) => h.setStart(who, { startDate });
const plan = async (who) => ok(await h.years(who)).plan;

before(() => h.start());
after(() => h.stop());
afterEach(() => { challenge.indiaNow = realNow; });

test("choosing needs a signed-in user", async () => {
  ok(await request(h.app).put(`${base}/start-date`).send({ startDate: "2027-01-05" }), 401);
});

test("asked for before the first saving; nothing can be saved without it", async () => {
  const a = await newUser();
  assert.deepEqual(await plan(a), {
    startDate: null, endDate: null, locked: false, needsStartDate: true, minStartDate: "2027-01-01", maxStartDate: "2100-12-31",
  });
  ok(await h.put(a, 2027, 1, { saved: true }), 409);
  ok(await h.deposit(a, 5), 201);
  ok(await h.allocate(a, 2027, 1, 1), 409);
  assert.equal(await h.Entry.countDocuments({ user: h.users[a].id }), 0);
  assert.equal(ok(await h.extra(a)).balance, 5, "the refused allocation moved nothing");
  assert.equal((await plan(a)).needsStartDate, true, "Extra Savings alone isn't a savings entry");
});

test("the chosen date and its end are stored, and come back in every session", async () => {
  for (const [start, end] of [["2027-01-01", "2027-12-31"], ["2027-02-01", "2027-12-31"], ["2027-01-20", "2027-12-31"], ["2028-02-29", "2028-12-31"]]) {
    const a = await newUser();
    const answer = ok(await choose(a, start));
    assert.deepEqual([answer.plan.startDate, answer.plan.endDate, answer.plan.needsStartDate, answer.minYear], [start, end, false, Number(start.slice(0, 4))]);
    assert.deepEqual(await plan(a), answer.plan);
    const stored = await h.Plan.findOne({ user: h.users[a].id }).lean();
    assert.deepEqual([stored.startDate, stored.endDate, stored.lockedAt], [start, end, null]);
  }
});

test("day 1 is the start date, amounts follow the day number, and dates are stored", async () => {
  today("2027-01-23");
  const a = await newUser();
  ok(await choose(a, "2027-01-20"));
  const { entries, summary } = ok(await h.year(a, 2027));
  assert.deepEqual([entries[0].date, entries[0].amount, entries[12].date, entries[12].amount, entries.at(-1).date], ["2027-01-20", 1, "2027-02-01", 13, "2027-12-31"]);
  assert.deepEqual([summary.outstandingDays, summary.outstandingAmount, summary.targetAmount], [4, 10, (346 * 347) / 2]);

  const saved = ok(await h.put(a, 2027, 13, { saved: true }));
  assert.equal(saved.entry.date, "2027-02-01");
  const stored = await h.Entry.findOne({ user: h.users[a].id }).lean();
  assert.deepEqual([stored.day, stored.date, stored.amount, stored.challenge], [13, "2027-02-01", 13, "daily-savings-2027-01-20"]);

  ok(await h.add(a, 2027, 13, 50), 201);
  assert.equal(ok(await h.day(a, 2027, 13)).totalAmount, 63);
  ok(await h.deposit(a, 10), 201);
  assert.equal(ok(await h.allocate(a, 2027, 2, 2), 201).entry.date, "2027-01-21");
  assert.deepEqual(ok(await h.history(a, 2027)).items.map((i) => i.date), ["2027-01-21", "2027-02-01", "2027-02-01"]);
  assert.deepEqual(ok(await h.years(a)).years.map((y) => [y.year, y.savedAmount, y.outstandingDays]), [[2027, 15, 3]]);
});

test("an earlier date can be chosen, and the next year's challenge starts on 1 January", async () => {
  today("2027-01-20");
  const a = await newUser();
  ok(await choose(a, "2027-01-01"));
  assert.equal(ok(await h.year(a, 2027)).summary.outstandingDays, 20);
  ok(await choose(a, "2027-01-05"));
  assert.equal(ok(await h.year(a, 2027)).summary.outstandingDays, 16);
  const next = ok(await h.year(a, 2028));
  assert.deepEqual([next.challenge, next.entries[0].date, next.entries.length], ["daily-savings-2028", "2028-01-01", 366]);
  ok(await choose(a, "2028-06-01"));
  ok(await h.year(a, 2027), 400);
});

test("the last day is 31 December; there is no day after it, leap years included", async () => {
  for (const [start, year, days] of [["2027-02-01", 2027, 334], ["2028-02-01", 2028, 335]]) {
    const a = await newUser(start);
    assert.equal(ok(await h.put(a, year, days, { saved: true })).entry.date, `${year}-12-31`);
    ok(await h.put(a, year, days + 1, { saved: true }), 400);
    ok(await h.deposit(a, 5), 201);
    ok(await h.allocate(a, year, days + 1, 1), 400);
  }
});

test("saved in December for next year: the challenge date and the real time stay apart", async () => {
  today("2026-12-30");
  const a = await newUser("2027-01-01");
  const from = Date.now();
  for (const day of [5, 31, 32]) ok(await h.put(a, 2027, day, { saved: true }));
  ok(await h.add(a, 2027, 5, 50), 201);
  ok(await h.deposit(a, 3), 201);
  ok(await h.allocate(a, 2027, 60, 3), 201);
  const to = Date.now();
  const real = (at) => Date.parse(at) >= from && Date.parse(at) <= to;

  const { entries, summary } = ok(await h.year(a, 2027));
  const saved = entries.filter((e) => e.saved);
  assert.deepEqual(saved.map((e) => e.date), ["2027-01-05", "2027-01-31", "2027-02-01"]);
  assert.ok(saved.every((e) => real(e.savedAt)));
  assert.deepEqual([summary.savedAmount, summary.outstandingDays], [71, 0], "nothing is due before the start");

  const history = ok(await h.history(a, 2027)).items;
  assert.deepEqual(history.map((i) => i.date), ["2027-01-05", "2027-02-01", "2027-01-31", "2027-01-05"]);
  assert.ok(history.every((i) => real(i.at)), "when it really happened");
  const moved = ok(await h.ledger(a)).items[0];
  assert.ok(moved.date === "2027-03-01" && real(moved.at));

  today("2027-01-07");
  assert.equal(ok(await h.year(a, 2027)).summary.outstandingDays, 6, "7 days due, the 5th saved in advance");
});

test("a plan stored with another end date still ends on 31 December", async () => {
  const a = await newUser("2027-01-20");
  await h.Plan.updateOne({ user: h.users[a].id }, { endDate: "2028-01-19" });
  assert.equal((await plan(a)).endDate, "2027-12-31");
});

test("changeable until the first saving, then fixed, even after unsaving", async () => {
  const a = await newUser();
  ok(await choose(a, "2027-01-05"));
  ok(await choose(a, "2027-01-10"));
  assert.equal(await h.Plan.countDocuments({ user: h.users[a].id }), 1);
  ok(await h.put(a, 2027, 1, { saved: false })); // changes nothing
  assert.equal((await plan(a)).locked, false);
  ok(await h.put(a, 2027, 1, { saved: true }));
  assert.equal((await plan(a)).locked, true);
  ok(await choose(a, "2027-01-20"), 409);
  ok(await h.put(a, 2027, 1, { saved: false }));
  ok(await choose(a, "2027-01-20"), 409);
  assert.equal((await plan(a)).startDate, "2027-01-10");
});

test("money from Extra Savings in a day locks the date too", async () => {
  const a = await newUser("2027-01-05");
  ok(await h.deposit(a, 5), 201);
  assert.equal((await plan(a)).locked, false);
  ok(await h.allocate(a, 2027, 9, 5), 201);
  ok(await choose(a, "2027-01-20"), 409);
});

test("saving and changing the date at the same moment never disagree", async () => {
  for (let i = 0; i < 8; i += 1) {
    const a = await newUser("2027-01-05");
    const [save, change] = await Promise.all([h.put(a, 2027, 1, { saved: true }), choose(a, "2027-01-20")]);
    assert.ok([200, 409].includes(save.status) && [200, 409].includes(change.status), `${save.status} ${change.status}`);
    const { startDate } = await plan(a);
    const entries = await h.Entry.find({ user: h.users[a].id }).lean();
    assert.equal(entries.length, save.status === 200 ? 1 : 0);
    for (const entry of entries) assert.equal(entry.date, startDate);
  }
});

test("people who saved before this keep their challenge and are never asked", async () => {
  today("2027-01-23");
  const a = await newUser();
  const at = new Date();
  await h.Entry.create({ user: h.users[a].id, challenge: "daily-savings-2027", day: 20, date: "2027-01-20", amount: 20, saved: true, savedAt: at, lastChangedAt: at, version: 1 });
  const before = await h.Entry.find({ user: h.users[a].id }).lean();

  assert.deepEqual([(await plan(a)).needsStartDate, (await plan(a)).startDate, (await plan(a)).locked], [false, null, true]);
  ok(await choose(a, "2027-01-20"), 409);
  const data = ok(await h.year(a, 2027));
  assert.deepEqual([data.challenge, data.entries[0].date, data.entries[19].saved, data.summary.outstandingDays], ["daily-savings-2027", "2027-01-01", true, 22]);
  assert.deepEqual(await h.Entry.find({ user: h.users[a].id }).lean(), before);

  ok(await h.put(a, 2027, 21, { saved: true }));
  assert.equal(ok(await h.year(a, 2027)).summary.savedAmount, 41);
  assert.equal(await h.Plan.countDocuments({ user: h.users[a].id }), 0);
});

test("invalid dates and extra fields are refused", async () => {
  const [a, b] = [await newUser(), await newUser()];
  for (const body of [
    {}, [], { startDate: null }, { startDate: 20270105 }, { startDate: "2026-12-31" }, { startDate: "2101-01-01" },
    { startDate: "2027-02-29" }, { startDate: "2027-13-01" }, { startDate: "05-01-2027" }, { startDate: "2027-1-5" },
    { startDate: "2027-01-05T00:00:00Z" }, { startDate: { $gt: "" } }, { startDate: "2027-01-05", endDate: "2030-01-01" },
    { startDate: "2027-01-05", user: h.users[b].id },
  ]) {
    ok(await h.setStart(a, body), 400);
  }
  assert.equal(await h.Plan.countDocuments({ user: { $in: [h.users[a].id, h.users[b].id] } }), 0);
});
