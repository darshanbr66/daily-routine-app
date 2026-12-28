/** Without transactions a change is refused, never saved without its record. */
process.env.TEST_TOPOLOGY = "standalone";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const { createHarness } = require("./harness");

const h = createHarness();
before(async () => {
  await h.start({ topology: "standalone" });
  await h.makeUser("a");
});
after(() => h.stop());

test("standalone MongoDB: reads work, writes get 503 and store nothing", async () => {
  assert.equal((await h.year("a", 2027)).status, 200);
  assert.equal((await h.put("a", 2027, 1, { saved: true })).status, 503);
  assert.equal(await h.Entry.countDocuments(), 0);
  assert.equal(await h.Event.countDocuments(), 0);

  assert.equal((await h.extra("a")).body.data.balance, 0);
  assert.equal((await h.deposit("a", 100)).status, 503);
  assert.equal((await h.Account.countDocuments()) + (await h.Tx.countDocuments()), 0);
});
