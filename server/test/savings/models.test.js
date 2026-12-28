/** Savings models: unique indexes and the append-only audit guard. */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { createHarness } = require("./harness");

const h = createHarness();
before(() => h.start());
after(() => h.stop());

const user = new mongoose.Types.ObjectId();
const now = new Date();
const entry = (over = {}) => ({
  user, challenge: "daily-savings-2027", day: 1, date: "2027-01-01", amount: 1,
  saved: true, savedAt: now, lastChangedAt: now, version: 1, ...over,
});
const event = (over = {}) => ({
  user, challenge: "daily-savings-2027", day: 1, date: "2027-01-01", amount: 1,
  action: "saved", version: 1, at: now, ...over,
});

test("one entry per user, year and day", async () => {
  await h.Entry.create(entry());
  await assert.rejects(h.Entry.create(entry()), { code: 11000 });
  await h.Entry.create(entry({ challenge: "daily-savings-2028", date: "2028-01-01" }));
  await h.Entry.create(entry({ user: new mongoose.Types.ObjectId() }));
});

test("schema refuses impossible values", async () => {
  for (const bad of [{ day: 0 }, { day: 367 }, { day: 1.5 }, { challenge: "2027" }, { amount: 0 }]) {
    await assert.rejects(h.Entry.create(entry({ user: new mongoose.Types.ObjectId(), ...bad })), { name: "ValidationError" });
  }
});

test("audit records are append-only", async () => {
  const doc = await h.Event.create(event());
  await assert.rejects(h.Event.create(event()), { code: 11000 });

  const E = h.Event;
  const change = { $set: { action: "unsaved" } };
  const attempts = {
    updateOne: () => E.updateOne({ _id: doc._id }, change),
    updateMany: () => E.updateMany({}, change),
    findOneAndUpdate: () => E.findOneAndUpdate({ _id: doc._id }, change),
    findByIdAndUpdate: () => E.findByIdAndUpdate(doc._id, change),
    findOneAndReplace: () => E.findOneAndReplace({ _id: doc._id }, event()),
    replaceOne: () => E.replaceOne({ _id: doc._id }, event()),
    findOneAndDelete: () => E.findOneAndDelete({ _id: doc._id }),
    findByIdAndDelete: () => E.findByIdAndDelete(doc._id),
    deleteOne: () => E.deleteOne({ _id: doc._id }),
    deleteMany: () => E.deleteMany({ user }),
    bulkWrite: () => E.bulkWrite([{ deleteOne: { filter: { _id: doc._id } } }]),
    docDelete: () => doc.deleteOne(),
    docUpdate: () => doc.updateOne(change),
    docSave: () => { doc.action = "unsaved"; return doc.save(); },
  };
  for (const [name, run] of Object.entries(attempts)) {
    await assert.rejects(async () => run(), /cannot be changed/, name);
  }
  const stored = await E.find({ user }).lean();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].action, "saved");
});
