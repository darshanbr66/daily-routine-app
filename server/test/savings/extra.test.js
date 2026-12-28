/** Extra Savings: ledger, allocations, reversals and accounting. */
const { test, before, after, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const { createHarness, base } = require("./harness");

const h = createHarness();
let n = 0;
const newUser = async (role) => {
  const key = `extra${(n += 1)}`;
  await h.makeUser(key, role);
  return key;
};
const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
};
const funded = async (amount) => {
  const who = await newUser();
  ok(await h.deposit(who, amount), 201);
  return who;
};
const balance = async (who) => ok(await h.extra(who)).balance;
const day = async (who, year, number) => ok(await h.year(who, year)).entries[number - 1];

/**
 * Independent audit straight from the collections: the ledger replays to
 * the stored balance, every step included, and what left the balance is
 * exactly what the days hold.
 */
const audit = async (who) => {
  const user = h.users[who].id;
  const [ledger, account, entries] = await Promise.all([
    h.Tx.find({ user }).sort({ seq: 1 }).lean(),
    h.Account.findOne({ user }).lean(),
    h.Entry.find({ user }).lean(),
  ]);
  const byId = new Map(ledger.map((t) => [String(t._id), t]));
  const perDay = new Map();
  const reversedIds = [];
  let running = 0;
  ledger.forEach((t, i) => {
    assert.equal(t.seq, i + 1, "no gaps");
    let sign = t.type === "deposit" ? 1 : -1;
    if (t.type === "reversal") {
      const originals = t.reverses.map((id) => byId.get(String(id)));
      reversedIds.push(...t.reverses.map(String));
      assert.equal(originals.reduce((sum, o) => sum + o.amount, 0), t.amount);
      assert.ok(originals.every((o) => o.type !== "reversal" && o.day === t.day && o.challenge === t.challenge));
      sign = originals[0].type === "deposit" ? -1 : 1;
    }
    running += sign * t.amount;
    assert.ok(running >= 0);
    assert.equal(t.balanceAfter, running);
    if (t.day) {
      const key = `${t.challenge}/${t.day}`;
      perDay.set(key, (perDay.get(key) ?? 0) - sign * t.amount);
    }
  });
  assert.equal(new Set(reversedIds).size, reversedIds.length, "reversed once");
  assert.equal(account?.balance ?? 0, running);
  for (const e of entries) {
    assert.equal(e.extraAmount ?? 0, perDay.get(`${e.challenge}/${e.day}`) ?? 0);
    assert.ok((e.extraAmount ?? 0) <= e.amount);
    if (!e.saved) assert.ok((e.extraAmount ?? 0) < e.amount, "a fully funded day is saved");
  }
  return { ledger, balance: running, entries };
};

const originals = [];
const failing = (model, method = "create") => {
  originals.push([model, method, model[method]]);
  model[method] = () => { throw new Error("simulated failure"); };
};
const restore = () => { while (originals.length) { const [m, k, fn] = originals.pop(); m[k] = fn; } };

before(() => h.start());
after(() => h.stop());
afterEach(restore);

test("routes need a signed-in user", async () => {
  for (const [method, path] of [
    ["get", "/extra"], ["get", "/extra/transactions"], ["post", "/extra/deposits"],
    ["post", "/years/2027/entries/1/allocations"], ["post", `/extra/transactions/${"a".repeat(24)}/reversal`],
  ]) ok(await request(h.app)[method](base + path), 401);
});

test("deposits add up, with server time and running balance", async () => {
  const a = await newUser();
  assert.equal(await balance(a), 0);
  const t0 = Date.now();
  const first = ok(await h.deposit(a, 500), 201);
  assert.equal(first.balance, 500);
  ok(await h.deposit(a, 1), 201);
  assert.equal(await balance(a), 501);
  const { items } = ok(await h.ledger(a));
  assert.deepEqual(items.map((i) => [i.type, i.amount, i.balanceAfter]), [["deposit", 1, 501], ["deposit", 500, 500]]);
  assert.ok(Date.parse(items[1].at) >= t0 && Date.parse(items[1].at) <= Date.now());
  assert.equal(ok(await h.years(a)).years.length, 0, "extra money is not challenge savings");
  await audit(a);
});

test("the example: 500 in, 100 to day 100 → 400 left and the day saved", async () => {
  const a = await funded(500);
  const res = ok(await h.allocate(a, 2027, 100, 100), 201);
  assert.equal(res.balance, 400);
  assert.equal(res.entry.saved, true);
  assert.equal(res.entry.extraAmount, 100);
  assert.deepEqual([res.summary.savedAmount, res.summary.savedDays], [100, 1]);
  assert.deepEqual([res.transaction.year, res.transaction.day, res.transaction.date], [2027, 100, "2027-04-10"]);
  const { items } = ok(await h.history(a, 2027));
  assert.deepEqual(items.map((i) => [i.action, i.amount, i.extraAmount]), [["saved", 100, 100]]);
  await audit(a);
});

test("a partial allocation counts its money but doesn't save the day", async () => {
  const a = await funded(500);
  const first = ok(await h.allocate(a, 2027, 100, 40), 201);
  assert.deepEqual([first.entry.saved, first.entry.extraAmount, first.entry.savedAt], [false, 40, null]);
  assert.deepEqual([first.summary.savedAmount, first.summary.savedDays, first.balance], [40, 0, 460]);
  assert.equal(ok(await h.history(a, 2027)).items.length, 0);
  assert.deepEqual(ok(await h.years(a)).years.map((y) => y.savedAmount), [40]);

  ok(await h.allocate(a, 2027, 100, 61), 409); // needs only 60
  const second = ok(await h.allocate(a, 2027, 100, 60), 201);
  assert.deepEqual([second.entry.saved, second.summary.savedAmount, second.balance], [true, 100, 400]);
  await audit(a);
});

test("ticking a partly funded day adds only the rest; unticking returns the extra part", async () => {
  const a = await funded(500);
  ok(await h.allocate(a, 2027, 100, 30), 201);
  ok(await h.allocate(a, 2027, 100, 10), 201);
  const ticked = ok(await h.put(a, 2027, 100, { saved: true }));
  assert.deepEqual([ticked.entry.saved, ticked.entry.extraAmount, ticked.summary.savedAmount], [true, 40, 100]);
  assert.equal(await balance(a), 460, "ticking doesn't touch the balance");

  const unticked = ok(await h.put(a, 2027, 100, { saved: false }));
  assert.equal(unticked.returnedToExtra, 40);
  assert.deepEqual([unticked.entry.extraAmount, unticked.summary.savedAmount], [0, 0]);
  assert.equal(await balance(a), 500);

  // Again: only what is open is returned, not the reversed allocations
  ok(await h.allocate(a, 2027, 100, 100), 201);
  assert.equal(ok(await h.put(a, 2027, 100, { saved: false })).returnedToExtra, 100);
  const { ledger } = await audit(a);
  assert.deepEqual(ledger.map((t) => t.type), ["deposit", "allocation", "allocation", "reversal", "allocation", "reversal"]);
  assert.deepEqual(ok(await h.history(a, 2027)).items.map((i) => [i.action, i.extraAmount]), [["unsaved", 100], ["saved", 100], ["unsaved", 40], ["saved", 40]]);
  // An ordinary day is unaffected
  ok(await h.put(a, 2027, 5, { saved: true }));
  assert.equal(ok(await h.put(a, 2027, 5, { saved: false })).returnedToExtra, 0);
});

test("allocations are refused when the balance is too low or the day is saved", async () => {
  const a = await funded(50);
  ok(await h.allocate(a, 2027, 100, 51), 409);
  ok(await h.put(a, 2027, 10, { saved: true }));
  ok(await h.allocate(a, 2027, 10, 5), 409);
  const none = await newUser();
  ok(await h.allocate(none, 2027, 1, 1), 409);
  assert.equal((await audit(a)).ledger.length, 1);
  assert.equal(await h.Account.countDocuments({ user: h.users[none].id }), 0);
});

test("a repeated request is done once; the same key for something else is refused", async () => {
  const a = await newUser();
  const key = h.newKey();
  const first = ok(await h.deposit(a, 200, key), 201);
  const again = await h.deposit(a, 200, key);
  assert.equal(ok(again).transaction.id, first.transaction.id);
  assert.equal(again.headers["idempotent-replayed"], "true");
  ok(await h.deposit(a, 201, key), 422);
  ok(await h.allocate(a, 2027, 200, 200, key), 422);

  const key2 = h.newKey();
  ok(await h.allocate(a, 2027, 50, 20, key2), 201);
  ok(await h.allocate(a, 2027, 50, 20, key2), 200);
  ok(await h.allocate(a, 2027, 51, 20, key2), 422);
  ok(await h.allocate(a, 2028, 50, 20, key2), 422);
  assert.equal(await balance(a), 180);

  // Keys belong to one user
  const b = await newUser();
  ok(await h.deposit(b, 7, key), 201);
  await audit(a);
});

test("simultaneous duplicates are done once", async () => {
  const a = await newUser();
  const key = h.newKey();
  const deposits = await Promise.all(Array.from({ length: 8 }, () => h.deposit(a, 100, key)));
  assert.equal(deposits.filter((r) => r.status === 201).length, 1);
  assert.equal(deposits.filter((r) => r.status === 200).length, 7);
  const key2 = h.newKey();
  const allocations = await Promise.all(Array.from({ length: 8 }, () => h.allocate(a, 2027, 60, 30, key2)));
  assert.equal(allocations.filter((r) => r.status === 201).length, 1);
  assert.equal(allocations.filter((r) => r.status === 200).length, 7);
  assert.equal((await audit(a)).balance, 70);
});

test("simultaneous requests can't spend the same balance twice", async () => {
  const a = await funded(100);
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => h.allocate(a, 2027, 100 + i, 60)));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 9);
  assert.equal((await audit(a)).balance, 40);
});

test("simultaneous allocations can't overfill one day", async () => {
  const a = await funded(1000);
  const results = await Promise.all(Array.from({ length: 8 }, () => h.allocate(a, 2027, 100, 40)));
  assert.equal(results.filter((r) => r.status === 201).length, 2);
  assert.equal((await day(a, 2027, 100)).extraAmount, 80);
  await audit(a);
});

test("simultaneous deposits are all kept, first ones included", async () => {
  const a = await newUser();
  (await Promise.all(Array.from({ length: 10 }, (_, i) => h.deposit(a, i + 1)))).forEach((r) => ok(r, 201));
  assert.equal((await audit(a)).balance, 55);
});

test("a tick, an allocation and unticks at the same time stay consistent", async () => {
  const a = await funded(1000);
  for (let round = 0; round < 5; round += 1) {
    const results = await Promise.all([
      h.allocate(a, 2027, 90, 90), h.put(a, 2027, 90, { saved: true }),
      h.put(a, 2027, 90, { saved: false }), h.allocate(a, 2027, 90, 10), h.put(a, 2027, 90, { saved: false }),
    ]);
    results.forEach((r) => assert.ok([200, 201, 409].includes(r.status), JSON.stringify(r.body)));
    await audit(a);
  }
});

test("a failure at any step rolls everything back", async () => {
  const a = await funded(300);
  ok(await h.allocate(a, 2027, 100, 40), 201);
  ok(await h.allocate(a, 2027, 50, 50), 201);
  const snapshot = async () => JSON.stringify([
    await audit(a), await h.Event.find({ user: h.users[a].id }).sort({ _id: 1 }).lean(),
  ]);
  const beforeAll = await snapshot();
  const steps = [
    [h.Tx, "create", () => h.deposit(a, 10)],
    [h.Tx, "create", () => h.allocate(a, 2027, 100, 10)],
    [h.Entry, "create", () => h.allocate(a, 2027, 101, 10)],
    [h.Entry, "findOneAndUpdate", () => h.allocate(a, 2027, 100, 10)],
    [h.Event, "create", () => h.allocate(a, 2027, 100, 60)],
    [h.Tx, "create", () => h.put(a, 2027, 50, { saved: false })],
    [h.Account, "findOneAndUpdate", () => h.put(a, 2027, 50, { saved: false })],
    [h.Event, "create", () => h.put(a, 2027, 50, { saved: false })],
  ];
  for (const [model, method, run] of steps) {
    failing(model, method);
    ok(await run(), 500);
    restore();
    assert.equal(await snapshot(), beforeAll, `${model.modelName}.${method}`);
  }
});

test("reversals: once only, never below zero, never silently", async () => {
  const a = await funded(100);
  const dep = ok(await h.ledger(a)).items[0].id;
  const alloc = ok(await h.allocate(a, 2027, 80, 30), 201).transaction.id;

  ok(await h.reverse(a, dep), 409); // 30 of it is in use
  const back = ok(await h.reverse(a, alloc), 201);
  assert.deepEqual([back.balance, back.entry.extraAmount, back.summary.savedAmount], [100, 0, 0]);
  ok(await h.reverse(a, alloc), 409);
  ok(await h.reverse(a, back.transaction.id), 409);

  const full = ok(await h.allocate(a, 2027, 80, 80), 201).transaction.id;
  ok(await h.reverse(a, full), 409); // saved day: untick instead
  ok(await h.put(a, 2027, 80, { saved: false }));
  ok(await h.reverse(a, full), 409); // already returned by the untick

  const results = await Promise.all(Array.from({ length: 6 }, () => h.reverse(a, dep)));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 5);
  assert.equal((await audit(a)).balance, 0);

  const { items } = ok(await h.ledger(a));
  assert.equal(items.find((i) => i.id === dep).reversed, true);
  assert.equal(items.length, 6);
  for (const id of ["bad", "a".repeat(23), "A".repeat(24)]) ok(await h.reverse(a, id), 400);
  ok(await h.reverse(a, "a".repeat(24)), 404);
});

test("one balance serves every year; the days stay separate, leap day included", async () => {
  const a = await funded(1000);
  const leap = ok(await h.allocate(a, 2028, 60, 60), 201);
  assert.equal(leap.entry.date, "2028-02-29");
  ok(await h.allocate(a, 2028, 366, 366), 201);
  ok(await h.allocate(a, 2027, 366, 10), 400);
  ok(await h.allocate(a, 2027, 60, 20), 201);
  assert.deepEqual(await day(a, 2027, 60).then((d) => [d.date, d.saved, d.extraAmount]), ["2027-03-01", false, 20]);
  assert.equal(ok(await h.year(a, 2027)).summary.savedAmount, 20);
  assert.equal(ok(await h.year(a, 2028)).summary.savedAmount, 426);
  assert.equal(await balance(a), 554);
  ok(await h.put(a, 2028, 60, { saved: false }));
  assert.equal((await day(a, 2027, 60)).extraAmount, 20);
  await audit(a);
});

test("invalid amounts, keys and extra fields are refused", async () => {
  const a = await funded(100);
  for (const amount of [0, -5, 1.5, "10", null, undefined, true, [5], { $gt: 0 }, 10_000_001, 1e300]) {
    ok(await h.deposit(a, amount), 400);
    ok(await h.allocate(a, 2027, 50, amount), 400);
  }
  const post = (path, body, key = h.newKey()) => {
    const req = request(h.app).post(base + path).set(h.auth(a));
    return (key ? req.set("Idempotency-Key", key) : req).send(body);
  };
  for (const path of ["/extra/deposits", "/years/2027/entries/50/allocations"]) {
    ok(await post(path, { amount: 5 }, null), 400);
    ok(await post(path, { amount: 5 }, "short"), 400);
    ok(await post(path, [5]), 400);
    for (const field of ["user", "balance", "at", "day", "type"]) ok(await post(path, { amount: 5, [field]: 1 }), 400);
  }
  for (const cursor of ["0", "x", "-1"]) ok(await h.ledger(a, { cursor }), 400);
  assert.equal((await audit(a)).ledger.length, 1);
});

test("users can't see, spend or reverse each other's money, admins included", async () => {
  const a = await funded(100);
  const id = ok(await h.ledger(a)).items[0].id;
  for (const other of [await newUser(), await newUser("admin")]) {
    assert.equal(await balance(other), 0);
    assert.equal(ok(await h.ledger(other)).items.length, 0);
    ok(await h.allocate(other, 2027, 5, 5), 409);
    ok(await h.reverse(other, id), 404);
  }
  assert.equal(await balance(a), 100);
});

test("the ledger is paginated and append-only", async () => {
  const a = await newUser();
  for (const amount of [1, 2, 3, 4, 5]) ok(await h.deposit(a, amount), 201);
  const p1 = ok(await h.ledger(a, { limit: 3 }));
  const p2 = ok(await h.ledger(a, { limit: 3, cursor: p1.nextCursor }));
  assert.deepEqual([...p1.items, ...p2.items].map((i) => i.amount), [5, 4, 3, 2, 1]);
  assert.equal(p2.nextCursor, null);
  const user = h.users[a].id;
  for (const run of [
    () => h.Tx.updateOne({ user }, { amount: 9 }), () => h.Tx.deleteMany({ user }), () => h.Tx.deleteOne({ user }),
    () => h.Tx.findOneAndUpdate({ user }, { amount: 9 }), () => h.Tx.bulkWrite([{ deleteOne: { filter: { user } } }]),
  ]) await assert.rejects(async () => run(), /cannot be changed/);
  ok(await request(h.app).delete(`${base}/extra/transactions/${p1.items[0].id}`).set(h.auth(a)), 404);
  await audit(a);
});

test("entries and records from before Extra Savings still work", async () => {
  const a = await funded(50);
  const user = new (require("mongoose").Types.ObjectId)(h.users[a].id);
  const at = new Date();
  const old = { user, challenge: "daily-savings-2027", day: 9, date: "2027-01-09", amount: 9, version: 1 };
  await h.Entry.collection.insertOne({ ...old, saved: true, savedAt: at, lastChangedAt: at });
  await h.Event.collection.insertOne({ ...old, action: "saved", at });
  assert.equal(ok(await h.year(a, 2027)).summary.savedAmount, 9);
  assert.equal(ok(await h.history(a, 2027)).items[0].extraAmount, 0);
  const res = ok(await h.put(a, 2027, 9, { saved: false }));
  assert.deepEqual([res.returnedToExtra, res.summary.savedAmount], [0, 0]);
  ok(await h.allocate(a, 2027, 9, 9), 201);
  await audit(a);
});

test("random operations always balance", async () => {
  const a = await funded(400);
  let seed = 20270101;
  const rnd = (max) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % max; };
  for (let batch = 0; batch < 25; batch += 1) {
    const ops = Array.from({ length: 4 }, () => {
      const d = 20 + rnd(6);
      return [
        () => h.deposit(a, 1 + rnd(50)), () => h.allocate(a, 2027 + rnd(2), d, 1 + rnd(d)),
        () => h.put(a, 2027 + rnd(2), d, { saved: rnd(2) === 0 }),
        async () => { const { items } = ok(await h.ledger(a)); return h.reverse(a, items[rnd(items.length)].id); },
      ][rnd(4)]();
    });
    (await Promise.all(ops)).forEach((r) => assert.ok([200, 201, 409].includes(r.status), JSON.stringify(r.body)));
    await audit(a);
  }
});
