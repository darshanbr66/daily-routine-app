/**
 * Receipt pixel decoding with sharp/libvips (ADR-021, security §6.5).
 * Pure — no database. Real, decodable fixtures from helpers/images.js.
 */
process.env.NODE_ENV = "test";

const { test, describe, before, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");

const decoder = require("../../src/services/split/receiptDecoder");
const { sanitizeReceipt } = require("../../src/services/split/imageMetadata");
const img = require("./helpers/images");

const code = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error.code || (error.receiptTooLarge ? "TOO_LARGE" : error.receiptUnreadable ? "UNREADABLE" : error.message);
  }
  return "OK";
};

const ENV = ["SPLIT_RECEIPT_DECODE_CONCURRENCY", "SPLIT_RECEIPT_DECODE_QUEUE", "SPLIT_RECEIPT_MEMORY_MB", "SPLIT_APP_PROCESSES"];

before(async () => {
  await img.prepare();
});

afterEach(() => {
  for (const name of ENV) delete process.env[name];
  decoder.setTestDelay(0);
});

describe("valid images are decoded and re-encoded", () => {
  for (const [name, make, type, outType] of [
    ["JPEG", img.jpeg, "image/jpeg", "image/jpeg"],
    ["PNG", img.png, "image/png", "image/png"],
    ["WebP", img.webp, "image/webp", "image/jpeg"],
  ]) {
    test(`${name} → ${outType}; output decodes cleanly; bytes differ from the input`, async () => {
      const input = make({ width: 12 });
      const out = await sanitizeReceipt(input, type);
      assert.equal(out.contentType, outType);
      assert.equal(out.sanitizer.name, "sharp-reencode");
      assert.ok(!out.buffer.equals(input), "never the original bytes");
      const meta = await sharp(out.buffer, { failOn: "warning" }).metadata();
      assert.equal(`image/${meta.format}`, outType);
      assert.deepEqual([meta.width, meta.height], [12, 10]);
      await sharp(out.buffer, { failOn: "warning" }).raw().toBuffer(); // the whole output decodes
    });
  }

  test("re-encoding is deterministic (same input → same stored bytes)", async () => {
    const a = await sanitizeReceipt(img.jpeg(), "image/jpeg");
    const b = await sanitizeReceipt(img.jpeg(), "image/jpeg");
    assert.ok(a.buffer.equals(b.buffer));
  });
});

describe("metadata is stripped; only the re-encoded output remains", () => {
  for (const [name, make, type] of [
    ["JPEG", img.jpeg, "image/jpeg"],
    ["PNG", img.png, "image/png"],
    ["WebP", img.webp, "image/webp"],
  ]) {
    test(`${name}: EXIF/GPS, XMP, comments, private chunks and trailing data are gone`, async () => {
      const dirty = make({ metadata: true });
      assert.ok(img.containsSecret(dirty));
      const out = await sanitizeReceipt(dirty, type);
      assert.equal(img.containsSecret(out.buffer), false);
      const meta = await sharp(out.buffer).metadata();
      for (const field of ["exif", "xmp", "iptc", "icc", "comments"]) assert.equal(meta[field], undefined, field);
      assert.equal(meta.orientation, undefined);
    });
  }

  test("EXIF orientation is applied to the pixels, then dropped", async () => {
    const rotated = await sanitizeReceipt(img.jpeg({ width: 20, metadata: true, orientation: 6 }), "image/jpeg");
    assert.deepEqual([rotated.width, rotated.height], [10, 20]);
    const upright = await sanitizeReceipt(img.jpeg({ width: 20, metadata: true, orientation: 1 }), "image/jpeg");
    assert.deepEqual([upright.width, upright.height], [20, 10]);
  });
});

describe("corrupt pixel data is refused (structurally valid files)", () => {
  test("JPEG with truncated entropy-coded data → 422 RECEIPT_UNREADABLE", async () => {
    const bad = img.corruptJpeg();
    // the structural pre-filter alone accepts it: only decoding finds the damage
    assert.doesNotThrow(() => require("../../src/services/split/imageMetadata").prefilter(bad, "image/jpeg"));
    assert.equal(await code(sanitizeReceipt(bad, "image/jpeg")), "RECEIPT_UNREADABLE");
  });

  test("WebP with a truncated VP8 bitstream → 422 RECEIPT_UNREADABLE", async () => {
    const bad = img.corruptWebp();
    assert.doesNotThrow(() => require("../../src/services/split/imageMetadata").prefilter(bad, "image/webp"));
    assert.equal(await code(sanitizeReceipt(bad, "image/webp")), "RECEIPT_UNREADABLE");
  });

  test("random bytes inside a JPEG scan never pass", async () => {
    let seed = 11;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed & 0xff;
    };
    const good = img.jpeg({ width: 24 });
    const sos = good.lastIndexOf(Buffer.from([0xff, 0xda]));
    const scanStart = sos + 2 + good.readUInt16BE(sos + 2);
    let refused = 0;
    for (let round = 0; round < 10; round += 1) {
      const bad = Buffer.from(good);
      for (let i = scanStart; i < bad.length - 2; i += 1) {
        bad[i] = next();
        if (bad[i] === 0xff) bad[i] = 0x00; // keep it structurally valid (no markers in the scan)
      }
      const result = await code(sanitizeReceipt(bad, "image/jpeg"));
      if (result === "RECEIPT_UNREADABLE") refused += 1;
      else assert.equal(result, "OK"); // garbage that happens to decode is re-encoded, never stored as-is
    }
    assert.ok(refused >= 8, `refused ${refused} of 10`);
  });

  test("a declared format that differs from the decoded one is refused", async () => {
    assert.equal(await code(decoder.reencode(img.png(), "image/jpeg")), "UNREADABLE");
    assert.equal(await code(decoder.reencode(img.jpeg(), "image/gif")), "UNREADABLE");
  });
});

describe("decompression bombs and oversized images", () => {
  test("a header claiming > 50 MP is refused before any pixel is allocated (decoder limit)", async () => {
    const rssBefore = process.memoryUsage().rss;
    for (const bomb of [img.bombJpeg(10000, 6000), img.bombJpeg(65000, 65000), img.bombPng(8000, 7000), img.bombPng(60000, 60000)]) {
      const type = bomb[0] === 0xff ? "image/jpeg" : "image/png";
      assert.equal(await code(decoder.reencode(bomb, type)), "TOO_LARGE");
    }
    const grewMb = (process.memoryUsage().rss - rssBefore) / 1048576;
    assert.ok(grewMb < 100, `memory grew by ${grewMb} MB`);
  });

  test("through the pipeline, > 50 MP JPEG/PNG headers are already refused by the structural pre-filter (422); the decoder limit is the second layer", async () => {
    assert.equal(await code(sanitizeReceipt(img.bombJpeg(10000, 6000), "image/jpeg")), "RECEIPT_UNREADABLE");
    assert.equal(await code(sanitizeReceipt(img.bombPng(8000, 7000), "image/png")), "RECEIPT_UNREADABLE");
    assert.equal(await code(sanitizeReceipt(img.bombPng(16000, 3000), "image/png")), "RECEIPT_UNREADABLE");
  });

  test("large but allowed images are scaled to ≤ 4000 px on the longest side, never enlarged", async () => {
    const wide = await img.largeJpeg(6000, 1500);
    const out = await sanitizeReceipt(wide, "image/jpeg");
    assert.deepEqual([out.width, out.height], [4000, 1000]);
    const tall = await img.largeJpeg(1000, 5000);
    const outTall = await sanitizeReceipt(tall, "image/jpeg");
    assert.deepEqual([outTall.width, outTall.height], [800, 4000]);
    const small = await sanitizeReceipt(img.jpeg({ width: 5 }), "image/jpeg");
    assert.deepEqual([small.width, small.height], [5, 10]);
  });
});

describe("decode concurrency (per process, from memory and process count)", () => {
  test("slots are derived from memory ÷ 4 ÷ processes ÷ 320 MB, clamped to [1, CPUs]", () => {
    const cpus = require("node:os").cpus().length;
    process.env.SPLIT_RECEIPT_MEMORY_MB = "1024";
    assert.equal(decoder.limits().slots, 1); // 1 GB VPS
    process.env.SPLIT_RECEIPT_MEMORY_MB = "4096";
    process.env.SPLIT_APP_PROCESSES = "2";
    assert.equal(decoder.limits().slots, 1); // 4 GB, 2 processes → 512 MB each → 1
    process.env.SPLIT_APP_PROCESSES = "1";
    assert.equal(decoder.limits().slots, Math.min(cpus, 3)); // 4 GB, 1 process → 1024 MB → 3
    process.env.SPLIT_RECEIPT_MEMORY_MB = "65536";
    assert.ok(decoder.limits().slots <= cpus);
    process.env.SPLIT_RECEIPT_DECODE_CONCURRENCY = "2";
    assert.equal(decoder.limits().slots, 2); // explicit setting wins
    process.env.SPLIT_RECEIPT_DECODE_CONCURRENCY = "abc"; // invalid → ignored
    assert.ok(decoder.limits().slots >= 1);
  });

  test("never more than `slots` decodes at once; a bounded queue; overflow → 503 TRY_AGAIN; slots released after failures", async () => {
    process.env.SPLIT_RECEIPT_DECODE_CONCURRENCY = "2";
    process.env.SPLIT_RECEIPT_DECODE_QUEUE = "3";
    decoder.setTestDelay(80);
    decoder.resetStats();
    const inputs = Array.from({ length: 8 }, (_, i) => (i % 2 ? img.corruptJpeg() : img.jpeg({ width: 2 + i })));
    const results = await Promise.all(inputs.map((b) => code(sanitizeReceipt(b, "image/jpeg"))));
    const stats = decoder.stats();
    assert.equal(stats.maxActive, 2, JSON.stringify(stats));
    assert.equal(results.filter((r) => r === "TRY_AGAIN").length, 3, results.join(","));
    assert.equal(results.filter((r) => r !== "TRY_AGAIN").length, 5);
    assert.equal(stats.active, 0, "every slot released, including after decode failures");
    assert.equal(stats.waiting, 0);
    // and the decoder is usable again afterwards
    decoder.setTestDelay(0);
    assert.equal(await code(sanitizeReceipt(img.jpeg(), "image/jpeg")), "OK");
  });
});
