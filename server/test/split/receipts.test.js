/**
 * Split & Settle Phase 3 — receipts (security §6, ADR-010, financial
 * rules CC-12). Real app on a single-node replica set; GridFS checked
 * directly after every scenario.
 */
process.env.TEST_TOPOLOGY = "replset";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mongoose = require("mongoose");

const { createHarness, newKey } = require("./helpers/harness");
const { reconcile } = require("./helpers/reconcile");
const img = require("./helpers/images");

const h = createHarness();
const { base } = h;
let storage, receiptService, activityService;

before(async () => {
  await img.prepare();
  await h.start();
  storage = require("../../src/services/split/receiptStorage.js");
  receiptService = require("../../src/services/split/receipt.service.js");
  activityService = require("../../src/services/split/activity.service.js");
  for (const [key, first] of [
    ["a", "Asha"],
    ["b", "Bala"],
    ["c", "Chitra"],
    ["d", "Dev"],
    ["e", "Esha"],
  ]) {
    await h.makeUser(key, first, "Test");
  }
});

after(() => h.stop());

const ok = (res, status = 200, code) => h.expectStatus(res, status, code);

const upload = (who, groupId, expenseId, buffer, { type = "image/jpeg", name = "receipt.jpg", key = newKey() } = {}) =>
  h
    .api()
    .post(`${base}/groups/${groupId}/expenses/${expenseId}/receipts`)
    .set(h.as(who))
    .set("Idempotency-Key", key)
    .attach("file", buffer, { filename: name, contentType: type });

const removeReceipt = (who, groupId, expenseId, fileId, key = newKey()) =>
  h
    .api()
    .delete(`${base}/groups/${groupId}/expenses/${expenseId}/receipts/${fileId}`)
    .set(h.as(who))
    .set("Idempotency-Key", key);

const download = (who, groupId, expenseId, fileId) =>
  h
    .api()
    .get(`${base}/groups/${groupId}/expenses/${expenseId}/receipts/${fileId}`)
    .set(h.as(who))
    .buffer(true)
    .parse((res, done) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => done(null, Buffer.concat(chunks)));
    });

const files = () => mongoose.connection.collection("splitReceipts.files");
const chunksCount = () => mongoose.connection.collection("splitReceipts.chunks").countDocuments({});
const filesOf = (expenseId) => files().find({ "metadata.expense": new mongoose.Types.ObjectId(expenseId) }).toArray();
const quotaOf = async (who) => {
  const row = await h.SplitReceiptQuota.findById(h.users[who].id).lean();
  return row ? row.bytes : 0;
};

/** Every attached file is listed on its expense, every listed receipt is attached, quotas add up. */
const checkStorage = async () => {
  const all = await files().find({}).toArray();
  const expenses = await h.SplitExpense.find({}, { receipts: 1, group: 1 }).lean();
  const listed = new Map();
  for (const e of expenses) for (const r of e.receipts) listed.set(String(r.fileId), { expense: e, receipt: r });
  const attached = all.filter((f) => f.metadata.state === "attached");
  assert.equal(attached.length, listed.size, "attached files = listed receipts");
  for (const f of attached) {
    const entry = listed.get(String(f._id));
    assert.ok(entry, "attached file must be listed");
    assert.equal(String(f.metadata.expense), String(entry.expense._id));
    assert.equal(String(f.metadata.group), String(entry.expense.group));
    assert.equal(f.length, entry.receipt.size);
  }
  const perUser = new Map();
  for (const f of attached) perUser.set(String(f.metadata.uploadedBy), (perUser.get(String(f.metadata.uploadedBy)) || 0) + f.length);
  for (const row of await h.SplitReceiptQuota.find({}).lean()) {
    assert.equal(row.bytes, perUser.get(String(row._id)) || 0, "quota counter = Σ attached sizes of the user");
  }
};

/** Test-only: set a user's counter to the real Σ of their attached files. */
const resyncQuota = async (who) => {
  const userId = new mongoose.Types.ObjectId(h.users[who].id);
  const [row] = await files()
    .aggregate([{ $match: { "metadata.uploadedBy": userId, "metadata.state": "attached" } }, { $group: { _id: null, bytes: { $sum: "$length" } } }])
    .toArray();
  await h.SplitReceiptQuota.collection.updateOne({ _id: userId }, { $set: { bytes: row ? row.bytes : 0 } });
};

const setup = async () => {
  const g = await h.group();
  const e = ok(await h.create("a", g.id, h.expenseBody(g.m)), 201).data.expense;
  return { g, e };
};

/* ------------------------------------------------------------------ */

describe("upload pipeline", () => {
  test("JPEG with GPS → sanitized bytes stored and served; metadata gone; expense lists it", async () => {
    const { g, e } = await setup();
    const q0 = await quotaOf("a");
    const dirty = img.jpeg({ metadata: true });
    const view = ok(await upload("a", g.id, e.id, dirty), 201).data.expense;
    assert.equal(view.receipts.length, 1);
    assert.equal(view.version, e.version, "receipts never change the expense version");
    const receipt = view.receipts[0];
    assert.equal(receipt.contentType, "image/jpeg");

    const res = await download("b", g.id, e.id, receipt.id);
    assert.equal(res.status, 200);
    assert.equal(res.headers["content-type"], "image/jpeg");
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["cache-control"], "private, no-store");
    assert.equal(img.containsSecret(res.body), false);
    assert.equal(res.body.length, receipt.size);

    const [file] = await filesOf(e.id);
    assert.equal(file.metadata.state, "attached");
    assert.equal(file.metadata.sanitizer.name, "sharp-reencode");
    assert.equal(file.metadata.sanitizer.prefilter.name, "jpeg-segments");
    assert.match(file.metadata.sanitizer.libvips, /^\d+\.\d+/);
    assert.equal(await quotaOf("a"), q0 + receipt.size);
    const activity = await h.SplitActivity.findOne({ group: g.id, action: "receipt_added" }).lean();
    assert.ok(activity);
    await checkStorage();
    await reconcile(g.id);
  });

  test("PNG and WebP accepted; extension and declared type are not trusted", async () => {
    const { g, e } = await setup();
    ok(await upload("a", g.id, e.id, img.png({ metadata: true }), { type: "image/png", name: "r.png" }), 201);
    ok(await upload("a", g.id, e.id, img.webp({ metadata: true }), { type: "image/webp", name: "r.webp" }), 201);
    // PNG bytes declared as JPEG, named .jpg
    ok(await upload("a", g.id, e.id, img.png(), { type: "image/jpeg", name: "r.jpg" }), 422, "UNSUPPORTED_FILE_TYPE");
    ok(await upload("a", g.id, e.id, img.pdf(), { type: "application/pdf", name: "r.pdf" }), 422, "UNSUPPORTED_FILE_TYPE");
    ok(await upload("a", g.id, e.id, img.pdf(), { type: "image/jpeg", name: "r.jpg" }), 422, "UNSUPPORTED_FILE_TYPE");
    ok(await upload("a", g.id, e.id, img.heic(), { type: "image/heic", name: "r.heic" }), 422, "UNSUPPORTED_IMAGE_FORMAT");
    ok(await upload("a", g.id, e.id, Buffer.from("<html><script>x</script></html>"), { type: "image/png", name: "r.png" }), 422);
    const broken = img.png().subarray(0, 40);
    ok(await upload("a", g.id, e.id, broken, { type: "image/png", name: "r.png" }), 422, "RECEIPT_UNREADABLE");
    const all = await filesOf(e.id);
    assert.equal(all.length, 2, "refused files are never stored");
    for (const f of all) assert.equal(f.metadata.state, "attached");
    for (const f of all) {
      const res = await download("a", g.id, e.id, f._id);
      assert.equal(img.containsSecret(res.body), false);
    }
    await checkStorage();
  });

  test("> 5 MB → 413 and nothing stored; missing file → 400", async () => {
    const { g, e } = await setup();
    const q0 = await quotaOf("a");
    const big = img.jpeg({ padding: 5 * 1024 * 1024 });
    ok(await upload("a", g.id, e.id, big), 413, "RECEIPT_TOO_LARGE");
    const res = await h
      .api()
      .post(`${base}/groups/${g.id}/expenses/${e.id}/receipts`)
      .set(h.as("a"))
      .set("Idempotency-Key", newKey())
      .field("x", "y");
    assert.equal(res.status, 400);
    assert.equal((await filesOf(e.id)).length, 0);
    assert.equal(await quotaOf("a"), q0);
  });

  test("Idempotency-Key is required for upload and removal", async () => {
    const { g, e } = await setup();
    const res = await h
      .api()
      .post(`${base}/groups/${g.id}/expenses/${e.id}/receipts`)
      .set(h.as("a"))
      .attach("file", img.jpeg(), { filename: "r.jpg", contentType: "image/jpeg" });
    ok(res, 400, "IDEMPOTENCY_KEY_REQUIRED");
    const view = ok(await upload("a", g.id, e.id, img.jpeg()), 201).data.expense;
    const del = await h.api().delete(`${base}/groups/${g.id}/expenses/${e.id}/receipts/${view.receipts[0].id}`).set(h.as("a"));
    ok(del, 400, "IDEMPOTENCY_KEY_REQUIRED");
  });
});

describe("pixel decoding through the API (ADR-021): failures store nothing", () => {
  const decoder = require("../../src/services/split/receiptDecoder");

  const nothingStored = async (expenseId, q0, filesBefore, chunksBefore) => {
    assert.equal((await filesOf(expenseId)).length, 0);
    assert.equal(await files().countDocuments({}), filesBefore);
    assert.equal(await chunksCount(), chunksBefore);
    assert.equal(await files().countDocuments({ "metadata.state": "pending" }), 0);
    assert.equal(await quotaOf("a"), q0);
  };

  test("corrupt pixel data, bombs, unsupported and malformed images → 4xx; no file, chunk, quota or activity", async () => {
    const { g, e } = await setup();
    const q0 = await quotaOf("a");
    const filesBefore = await files().countDocuments({});
    const chunksBefore = await chunksCount();
    const activitiesBefore = await h.SplitActivity.countDocuments({ group: g.id });
    for (const [buffer, type, status, code] of [
      [img.corruptJpeg(), "image/jpeg", 422, "RECEIPT_UNREADABLE"],
      [img.corruptWebp(), "image/webp", 422, "RECEIPT_UNREADABLE"],
      [img.bombJpeg(10000, 6000), "image/jpeg", 422, "RECEIPT_UNREADABLE"],
      [img.bombPng(60000, 60000), "image/png", 422, "RECEIPT_UNREADABLE"],
      [img.heic(), "image/heic", 422, "UNSUPPORTED_IMAGE_FORMAT"],
      [Buffer.from("GIF89a......"), "image/gif", 422, "UNSUPPORTED_FILE_TYPE"],
      [img.jpeg().subarray(0, 60), "image/jpeg", 422, "RECEIPT_UNREADABLE"],
    ]) {
      ok(await upload("a", g.id, e.id, buffer, { type }), status, code);
    }
    await nothingStored(e.id, q0, filesBefore, chunksBefore);
    assert.equal(await h.SplitActivity.countDocuments({ group: g.id }), activitiesBefore);
    await checkStorage();
  });

  test("an oversized photo is stored scaled to ≤ 4000 px; the stored file is the re-encoded output", async () => {
    const { g, e } = await setup();
    const big = await img.largeJpeg(6000, 1500);
    const receipt = ok(await upload("a", g.id, e.id, big), 201).data.expense.receipts[0];
    const res = await download("a", g.id, e.id, receipt.id);
    const meta = await require("sharp")(res.body).metadata();
    assert.deepEqual([meta.width, meta.height], [4000, 1000]);
    assert.equal(res.body.length, receipt.size);
    await checkStorage();
  });

  test("decoder busy → 503 TRY_AGAIN before anything is stored; the same key then succeeds once", async () => {
    const { g, e } = await setup();
    const q0 = await quotaOf("a");
    const filesBefore = await files().countDocuments({});
    const chunksBefore = await chunksCount();
    process.env.SPLIT_RECEIPT_DECODE_CONCURRENCY = "1";
    process.env.SPLIT_RECEIPT_DECODE_QUEUE = "1";
    decoder.setTestDelay(300);
    const key = newKey();
    let results;
    try {
      // two other decodes occupy the slot and the queue; ours overflows
      const blockers = [decoder.reencode(img.jpeg({ width: 20 }), "image/jpeg"), decoder.reencode(img.jpeg({ width: 21 }), "image/jpeg")];
      await new Promise((resolve) => setTimeout(resolve, 30));
      results = [await upload("a", g.id, e.id, img.jpeg(), { key })];
      await Promise.all(blockers);
    } finally {
      decoder.setTestDelay(0);
      delete process.env.SPLIT_RECEIPT_DECODE_CONCURRENCY;
      delete process.env.SPLIT_RECEIPT_DECODE_QUEUE;
    }
    ok(results[0], 503, "TRY_AGAIN");
    await nothingStored(e.id, q0, filesBefore, chunksBefore);
    // the 503 did not consume the key
    ok(await upload("a", g.id, e.id, img.jpeg(), { key }), 201);
    ok(await upload("a", g.id, e.id, img.jpeg(), { key }), 200);
    assert.equal((await filesOf(e.id)).length, 1);
    await checkStorage();
  });

  test("an unexpected decoder crash is a 4xx/5xx with no pending or accessible file", async () => {
    const { g, e } = await setup();
    const q0 = await quotaOf("a");
    const filesBefore = await files().countDocuments({});
    const chunksBefore = await chunksCount();
    const original = decoder.reencode;
    decoder.reencode = async () => {
      throw new Error("simulated libvips crash");
    };
    try {
      const res = await upload("a", g.id, e.id, img.jpeg());
      assert.ok(res.status >= 400, String(res.status));
      assert.notEqual(res.status, 201);
    } finally {
      decoder.reencode = original;
    }
    await nothingStored(e.id, q0, filesBefore, chunksBefore);
    await checkStorage();
  });
});

describe("upload switch (SPLIT_RECEIPT_UPLOADS_ENABLED, off by default)", () => {
  test("switched off: 403 before the file is read, nothing stored, canAddReceipt false; viewing and removing still work", async () => {
    const { g, e } = await setup();
    const existing = ok(await upload("a", g.id, e.id, img.jpeg()), 201).data.expense.receipts[0];
    const before = await files().countDocuments({});
    delete process.env.SPLIT_RECEIPT_UPLOADS_ENABLED;
    try {
      ok(await upload("a", g.id, e.id, img.jpeg({ width: 3 })), 403, "RECEIPT_UPLOADS_DISABLED");
      assert.equal(await files().countDocuments({}), before);
      const view = ok(await h.api().get(`${base}/groups/${g.id}/expenses/${e.id}`).set(h.as("a"))).data;
      assert.equal(view.permissions.canAddReceipt, false);
      ok(await download("a", g.id, e.id, existing.id), 200);
      ok(await removeReceipt("a", g.id, e.id, existing.id), 200);
    } finally {
      process.env.SPLIT_RECEIPT_UPLOADS_ENABLED = "true";
    }
    await checkStorage();
  });
});

describe("idempotent upload and removal (D5, CC-12)", () => {
  test("retry with the same key → replay, no second GridFS file; same key + other file → 422", async () => {
    const { g, e } = await setup();
    const key = newKey();
    const first = ok(await upload("a", g.id, e.id, img.jpeg(), { key }), 201).data.expense;
    const chunksBefore = await chunksCount();
    const again = await upload("a", g.id, e.id, img.jpeg(), { key });
    ok(again, 200);
    assert.equal(again.headers["idempotent-replayed"], "true");
    assert.deepEqual(again.body.data.expense.receipts, first.receipts);
    assert.equal((await filesOf(e.id)).length, 1);
    assert.equal(await chunksCount(), chunksBefore);
    ok(await upload("a", g.id, e.id, img.png(), { key, type: "image/png" }), 422, "IDEMPOTENCY_KEY_REUSED");
    assert.equal((await filesOf(e.id)).length, 1);
    await checkStorage();
  });

  test("concurrent uploads with the same key → exactly one receipt and one file", async () => {
    const { g, e } = await setup();
    const key = newKey();
    const results = await Promise.all(Array.from({ length: 6 }, () => upload("a", g.id, e.id, img.jpeg(), { key })));
    for (const res of results) assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    const expense = await h.SplitExpense.findById(e.id).lean();
    assert.equal(expense.receipts.length, 1);
    const stored = await filesOf(e.id);
    assert.equal(stored.length, 1, "losing requests deleted their pending files");
    assert.equal(stored[0].metadata.state, "attached");
    await checkStorage();
  });

  test("removal: file deleted, quota released, activity; repeat with the same key → 200 replay; new key → 404", async () => {
    const { g, e } = await setup();
    const q0 = await quotaOf("a");
    const view = ok(await upload("a", g.id, e.id, img.jpeg()), 201).data.expense;
    const fileId = view.receipts[0].id;
    const key = newKey();
    const removed = ok(await removeReceipt("a", g.id, e.id, fileId, key)).data.expense;
    assert.equal(removed.receipts.length, 0);
    assert.equal(await quotaOf("a"), q0);
    assert.equal((await filesOf(e.id)).length, 0, "file and chunks deleted");
    const replay = await removeReceipt("a", g.id, e.id, fileId, key);
    ok(replay, 200);
    assert.equal(replay.headers["idempotent-replayed"], "true");
    ok(await removeReceipt("a", g.id, e.id, fileId), 404, "NOT_FOUND");
    assert.equal(await quotaOf("a"), q0, "a repeated removal never releases quota twice");
    ok(await download("a", g.id, e.id, fileId), 404);
    assert.ok(await h.SplitActivity.findOne({ group: g.id, action: "receipt_removed" }).lean());
    await checkStorage();
  });

  test("concurrent removals of one receipt (different keys) → one succeeds, quota released once", async () => {
    const { g, e } = await setup();
    const q0 = await quotaOf("a");
    ok(await upload("a", g.id, e.id, img.jpeg()), 201);
    const second = ok(await upload("a", g.id, e.id, img.png(), { type: "image/png" }), 201).data.expense;
    const target = second.receipts[0].id;
    const sizeLeft = second.receipts[1].size;
    assert.equal(second.receipts[0].size + sizeLeft, (await quotaOf("a")) - q0);
    const results = await Promise.all(Array.from({ length: 5 }, () => removeReceipt("a", g.id, e.id, target)));
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    for (const r of results.filter((x) => x.status !== 200)) assert.equal(r.status, 404);
    assert.equal(await quotaOf("a"), q0 + sizeLeft);
    await checkStorage();
  });
});

describe("limits", () => {
  test("at most five receipts per expense, also under concurrency", async () => {
    const { g, e } = await setup();
    for (let i = 0; i < 3; i += 1) ok(await upload("a", g.id, e.id, img.jpeg({ width: 2 + i })), 201);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => upload("a", g.id, e.id, img.jpeg({ width: 10 + i }))));
    assert.equal(results.filter((r) => r.status === 201).length, 2);
    for (const r of results.filter((x) => x.status !== 201)) assert.equal(r.body.code, "RECEIPT_LIMIT_REACHED");
    assert.equal((await h.SplitExpense.findById(e.id).lean()).receipts.length, 5);
    assert.equal((await filesOf(e.id)).length, 5, "refused uploads left no files");
    ok(await upload("a", g.id, e.id, img.jpeg()), 409, "RECEIPT_LIMIT_REACHED");
    await checkStorage();
  });

  test("100 MB per-user quota holds under concurrent uploads across groups", async () => {
    const one = await setup();
    const two = await setup();
    // re-encoding is deterministic: the same input always stores the same number of bytes
    const sanitized = ok(await upload("a", one.g.id, one.e.id, img.jpeg()), 201).data.expense.receipts[0].size;
    assert.equal((await require("../../src/services/split/imageMetadata").sanitizeReceipt(img.jpeg(), "image/jpeg")).buffer.length, sanitized);
    // leave room for exactly two more receipts
    await h.SplitReceiptQuota.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(h.users.a.id) },
      { $set: { bytes: receiptService.QUOTA_BYTES - 2 * sanitized } }
    );
    const targets = [one, one, two, two, two, one];
    const results = await Promise.all(targets.map((t) => upload("a", t.g.id, t.e.id, img.jpeg())));
    assert.equal(results.filter((r) => r.status === 201).length, 2);
    for (const r of results.filter((x) => x.status !== 201)) assert.equal(r.body.code, "RECEIPT_QUOTA_EXCEEDED");
    assert.equal(await quotaOf("a"), receiptService.QUOTA_BYTES);
    const pending = await files().countDocuments({ "metadata.state": "pending" });
    assert.equal(pending, 0, "refused uploads deleted their pending files");
    // other users are unaffected
    ok(await upload("b", one.g.id, one.e.id, img.jpeg()), 201);
    // put the counter back to the real total for the following tests
    await resyncQuota("a");
    await checkStorage();
  });
});

describe("access", () => {
  test("upload: any active member, not only the creator, a payer or an admin; outsiders 404", async () => {
    const g = await h.group();
    // c created, d paid; b is admin; a is owner
    const e = ok(await h.create("c", g.id, h.expenseBody(g.m, { payers: [{ memberId: g.m.d, paidMinor: 90000 }] })), 201).data.expense;
    ok(await upload("c", g.id, e.id, img.jpeg()), 201);
    ok(await upload("d", g.id, e.id, img.jpeg({ width: 3 })), 201);
    ok(await upload("b", g.id, e.id, img.jpeg({ width: 4 })), 201);
    ok(await upload("a", g.id, e.id, img.jpeg({ width: 5 })), 201);
    await h.makeUser("f", "Farah", "Test");
    const g2 = await h.group("a", ["b", "c", "d", "f"]);
    const e2 = ok(await h.create("a", g2.id, h.expenseBody(g2.m)), 201).data.expense;
    // f is a plain member who neither created, paid nor administers: allowed
    const asF = ok(await h.api().get(`${base}/groups/${g2.id}/expenses/${e2.id}`).set(h.as("f"))).data;
    assert.equal(asF.permissions.canAddReceipt, true);
    ok(await upload("f", g2.id, e2.id, img.jpeg()), 201);
    ok(await upload("e", g.id, e.id, img.jpeg()), 404);
    await checkStorage();
  });

  test("removal: any active member may remove any receipt; outsiders 404", async () => {
    const g = await h.group();
    const e = ok(await h.create("c", g.id, h.expenseBody(g.m, { payers: [{ memberId: g.m.d, paidMinor: 90000 }] })), 201).data.expense;
    const view = ok(await upload("d", g.id, e.id, img.jpeg()), 201).data.expense;
    const fileId = view.receipts[0].id;
    const g2 = await h.group();
    ok(await removeReceipt("d", g2.id, e.id, fileId), 404); // wrong group
    // a plain member who is not the uploader or creator
    const g3 = await h.group("a", ["b", "c", "d", "e"]);
    const e3 = ok(await h.create("a", g3.id, h.expenseBody(g3.m)), 201).data.expense;
    const v3 = ok(await upload("a", g3.id, e3.id, img.jpeg()), 201).data.expense;
    ok(await removeReceipt("e", g3.id, e3.id, v3.receipts[0].id), 200);
    ok(await removeReceipt("e", g.id, e.id, fileId), 404); // e is not in g
    ok(await removeReceipt("c", g.id, e.id, fileId), 200); // creator
    await checkStorage();
  });

  test("receipts are scoped to their expense and group; pending and removed files are never served", async () => {
    const { g, e } = await setup();
    const other = ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "Taxi", amountMinor: 1200, payers: [{ memberId: g.m.a, paidMinor: 1200 }] })), 201).data.expense;
    const view = ok(await upload("a", g.id, e.id, img.jpeg()), 201).data.expense;
    const fileId = view.receipts[0].id;
    ok(await download("a", g.id, other.id, fileId), 404); // other expense
    const g2 = await setup();
    ok(await download("a", g2.g.id, e.id, fileId), 404); // other group
    ok(await download("a", g2.g.id, g2.e.id, fileId), 404);

    // a pending file (stored, never attached) for this expense
    const pendingId = await storage.store(img.jpeg(), {
      group: new mongoose.Types.ObjectId(g.id),
      expense: new mongoose.Types.ObjectId(e.id),
      contentType: "image/jpeg",
      size: img.jpeg().length,
      uploadedBy: new mongoose.Types.ObjectId(h.users.a.id),
      uploadedAt: new Date(),
    });
    ok(await download("a", g.id, e.id, pendingId), 404);
    // even if it were listed on the expense, a pending file is not served
    await h.SplitExpense.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(e.id) },
      { $push: { receipts: { fileId: pendingId, contentType: "image/jpeg", size: 1, uploadedByMember: new mongoose.Types.ObjectId(g.m.a), uploadedAt: new Date() } } }
    );
    ok(await download("a", g.id, e.id, pendingId), 404);
    await h.SplitExpense.collection.updateOne({ _id: new mongoose.Types.ObjectId(e.id) }, { $pull: { receipts: { fileId: pendingId } } });
    await storage.remove(pendingId);
    ok(await download("a", g.id, e.id, new mongoose.Types.ObjectId()), 404);
    ok(await download("a", g.id, e.id, "not-an-id"), 404);
  });

  test("former members read receipts only of expenses that involve them; they can't upload", async () => {
    const g = await h.group();
    const involving = ok(await h.create("a", g.id, h.expenseBody(g.m, { splitInput: { participants: [g.m.a, g.m.d] } })), 201).data.expense;
    const notInvolving = ok(await h.create("a", g.id, h.expenseBody(g.m, { description: "Other", splitInput: { participants: [g.m.a, g.m.b] } })), 201).data.expense;
    const r1 = ok(await upload("a", g.id, involving.id, img.jpeg()), 201).data.expense.receipts[0];
    const r2 = ok(await upload("a", g.id, notInvolving.id, img.jpeg()), 201).data.expense.receipts[0];
    // settle d's balance to zero by deleting the expense that involves them, then d leaves
    const deleted = ok(await h.del("a", g.id, involving.id, involving.version)).data.expense;
    ok(await h.api().post(`${base}/groups/${g.id}/leave`).set(h.as("d")).set("Idempotency-Key", newKey()).send({}), 200);
    ok(await download("d", g.id, involving.id, r1.id), 200);
    ok(await download("d", g.id, notInvolving.id, r2.id), 404);
    ok(await upload("d", g.id, involving.id, img.jpeg()), 403, "READ_ONLY_FORMER_MEMBER");
    assert.equal(deleted.status, "deleted");
  });

  test("deleted expense: no uploads or removals; restore brings receipts back", async () => {
    const { g, e } = await setup();
    const view = ok(await upload("a", g.id, e.id, img.jpeg()), 201).data.expense;
    const deleted = ok(await h.del("a", g.id, e.id, view.version)).data.expense;
    ok(await upload("a", g.id, e.id, img.jpeg({ width: 3 })), 409, "EXPENSE_DELETED");
    ok(await removeReceipt("a", g.id, e.id, view.receipts[0].id), 409, "EXPENSE_DELETED");
    ok(await download("a", g.id, e.id, view.receipts[0].id), 200);
    const restored = ok(await h.restore("a", g.id, e.id, deleted.version)).data.expense;
    assert.equal(restored.receipts.length, 1);
    await checkStorage();
    await reconcile(g.id);
  });

  test("locked group: receipts are not financial and continue; archived group refuses", async () => {
    const { g, e } = await setup();
    const lockService = require("../../src/services/split/lock.service.js");
    await lockService.lockGroup(g.id, { reason: "operator", lockedBy: "operator", operatorId: "op:test" });
    ok(await upload("a", g.id, e.id, img.jpeg()), 201);
    const g2 = await setup();
    ok(await h.api().post(`${base}/groups/${g2.g.id}/archive`).set(h.as("a")).send({}), 200);
    ok(await upload("a", g2.g.id, g2.e.id, img.jpeg()), 423, "GROUP_ARCHIVED");
    assert.equal((await filesOf(g2.e.id)).length, 0);
  });
});

describe("atomicity and cleanup", () => {
  test("a failed attach transaction rolls back and deletes the stored file; the key stays usable", async () => {
    const { g, e } = await setup();
    const q0 = await quotaOf("a");
    const key = newKey();
    activityService.failNextActivityInsertForTest();
    assert.equal((await upload("a", g.id, e.id, img.jpeg(), { key })).status, 500);
    assert.equal((await h.SplitExpense.findById(e.id).lean()).receipts.length, 0);
    assert.equal((await filesOf(e.id)).length, 0);
    assert.equal(await quotaOf("a"), q0);
    ok(await upload("a", g.id, e.id, img.jpeg(), { key }), 201);
    await checkStorage();
  });

  test("cleanup deletes old pending and removed files, never attached or recent pending ones", async () => {
    const { g, e } = await setup();
    const attached = ok(await upload("a", g.id, e.id, img.jpeg()), 201).data.expense.receipts[0];
    const meta = (state) => ({
      group: new mongoose.Types.ObjectId(g.id),
      expense: new mongoose.Types.ObjectId(e.id),
      contentType: "image/jpeg",
      size: 10,
      uploadedBy: new mongoose.Types.ObjectId(h.users.a.id),
      uploadedAt: new Date(),
      state,
    });
    const oldPending = await storage.store(img.jpeg(), meta());
    const freshPending = await storage.store(img.jpeg(), meta());
    const removed = await storage.store(img.jpeg(), meta());
    await files().updateOne({ _id: oldPending }, { $set: { uploadDate: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
    await files().updateOne({ _id: removed }, { $set: { "metadata.state": "removed" } });

    assert.equal(await storage.cleanup({ limit: 0, dryRun: true }), 2);
    assert.equal(await storage.cleanup({ limit: 1 }), 1, "bounded");
    await storage.cleanup({ limit: 0 });
    const left = (await filesOf(e.id)).map((f) => String(f._id)).sort();
    assert.deepEqual(left, [attached.id, String(freshPending)].sort());
    await storage.remove(freshPending);
    const orphanChunks = await mongoose.connection
      .collection("splitReceipts.chunks")
      .countDocuments({ files_id: { $in: [oldPending, removed] } });
    assert.equal(orphanChunks, 0);
  });

  test("a receipt upload stores exactly the re-encoded bytes (hash check)", async () => {
    const { g, e } = await setup();
    const dirty = img.png({ metadata: true });
    const expected = (await require("../../src/services/split/imageMetadata").sanitizeReceipt(dirty, "image/png")).buffer;
    const view = ok(await upload("a", g.id, e.id, dirty, { type: "image/png" }), 201).data.expense;
    const res = await download("a", g.id, e.id, view.receipts[0].id);
    const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
    assert.equal(sha(res.body), sha(expected));
  });
});
