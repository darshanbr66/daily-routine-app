/**
 * Receipt STRUCTURAL pre-filter (security §6.1–6.3, ADR-013, ADR-018): the
 * type is decided by the bytes, metadata is removed, the result is verified
 * structurally, and anything unreadable fails closed. Pure — no database,
 * no pixel decoding (that is receiptDecoder.test.js, ADR-021). Uses the
 * byte-built fixtures (`images.structural`).
 */
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");

const { prefilter: sanitizeReceipt, SUPPORTED_TYPES } = require("../../src/services/split/imageMetadata");
const jpegSanitizer = require("../../src/services/split/sanitizers/jpeg");
const pngSanitizer = require("../../src/services/split/sanitizers/png");
const webpSanitizer = require("../../src/services/split/sanitizers/webp");
const { detectType } = require("../../src/services/split/sanitizers/detect");
const images = require("./helpers/images");

const img = { ...images, ...images.structural };

const code = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return "OK";
};

describe("registry and detection", () => {
  test("allow-list is exactly JPEG, PNG, WebP", () => {
    assert.deepEqual([...SUPPORTED_TYPES].sort(), ["image/jpeg", "image/png", "image/webp"]);
  });

  test("type comes from the bytes", () => {
    assert.equal(detectType(img.jpeg()), "image/jpeg");
    assert.equal(detectType(img.png()), "image/png");
    assert.equal(detectType(img.webp()), "image/webp");
    assert.equal(detectType(img.pdf()), "application/pdf");
    assert.equal(detectType(img.heic()), "image/heic");
    assert.equal(detectType(Buffer.from("hello world, not an image")), null);
  });

  test("declared type must match the bytes; PDF, HEIC and unknown files are refused", () => {
    assert.equal(code(() => sanitizeReceipt(img.png(), "image/jpeg")), "UNSUPPORTED_FILE_TYPE");
    assert.equal(code(() => sanitizeReceipt(img.jpeg(), "image/png")), "UNSUPPORTED_FILE_TYPE");
    assert.equal(code(() => sanitizeReceipt(img.pdf(), "image/jpeg")), "UNSUPPORTED_FILE_TYPE");
    assert.equal(code(() => sanitizeReceipt(img.pdf(), "application/pdf")), "UNSUPPORTED_FILE_TYPE");
    assert.equal(code(() => sanitizeReceipt(img.heic(), "image/jpeg")), "UNSUPPORTED_IMAGE_FORMAT");
    assert.equal(code(() => sanitizeReceipt(img.jpeg(), "image/heic")), "UNSUPPORTED_IMAGE_FORMAT");
    assert.equal(code(() => sanitizeReceipt(Buffer.from("<svg onload=alert(1)>"), "image/svg+xml")), "UNSUPPORTED_FILE_TYPE");
    assert.equal(code(() => sanitizeReceipt(Buffer.from("GIF89a......"), "image/gif")), "UNSUPPORTED_FILE_TYPE");
    // a renamed text file declared as an image
    assert.equal(code(() => sanitizeReceipt(Buffer.from("just some text pretending"), "image/jpeg")), "UNSUPPORTED_FILE_TYPE");
    assert.equal(sanitizeReceipt(img.jpeg(), "image/jpg").contentType, "image/jpeg");
  });
});

describe("metadata is removed and the result verified", () => {
  for (const [name, make, type, sanitizer] of [
    ["JPEG", img.jpeg, "image/jpeg", jpegSanitizer],
    ["PNG", img.png, "image/png", pngSanitizer],
    ["WebP", img.webp, "image/webp", webpSanitizer],
  ]) {
    test(`${name}: GPS/XMP/comments/trailing data removed; clean input passes unchanged in structure`, () => {
      const dirty = make({ metadata: true });
      assert.ok(img.containsSecret(dirty));
      const out = sanitizeReceipt(dirty, type);
      assert.equal(out.contentType, type);
      assert.equal(img.containsSecret(out.buffer), false);
      assert.equal(sanitizer.verify(out.buffer), true);
      assert.deepEqual({ name: out.sanitizer.name, version: out.sanitizer.version }, { name: sanitizer.name, version: sanitizer.version });

      const clean = make();
      assert.equal(sanitizer.verify(sanitizer.sanitize(clean)), true);
      // sanitizing twice changes nothing
      const once = sanitizer.sanitize(dirty);
      assert.ok(sanitizer.sanitize(once).equals(once));
    });

    test(`${name}: verify() refuses an unsanitized file with metadata`, () => {
      assert.throws(() => sanitizer.verify(make({ metadata: true })));
    });
  }

  test("JPEG: orientation survives as a minimal Exif segment; GPS IFD does not", () => {
    const out = jpegSanitizer.sanitize(img.jpeg({ metadata: true, orientation: 6 }));
    const { parts } = jpegSanitizer.walk(out);
    const app1 = parts.filter((p) => p.kind === "segment" && p.marker === 0xe1);
    assert.equal(app1.length, 1);
    assert.equal(jpegSanitizer.readOrientation(out, app1[0]), 6);
    assert.ok(out.subarray(app1[0].start, app1[0].end).equals(jpegSanitizer.minimalExif(6)));
    // ICC profile kept
    assert.ok(parts.some((p) => p.marker === 0xe2 && out.toString("latin1", p.dataStart, p.dataStart + 11) === "ICC_PROFILE"));
    // orientation 1 → no Exif at all
    const upright = jpegSanitizer.sanitize(img.jpeg({ metadata: true, orientation: 1 }));
    assert.equal(jpegSanitizer.walk(upright).parts.filter((p) => p.marker === 0xe1).length, 0);
  });

  test("WebP: VP8X metadata flags cleared, RIFF size rewritten", () => {
    const out = webpSanitizer.sanitize(img.webp({ metadata: true }));
    const { chunks, riffEnd } = webpSanitizer.walk(out);
    assert.equal(riffEnd, out.length);
    assert.deepEqual(chunks.map((c) => c.type), ["VP8X", "VP8L"]);
    assert.equal(out[chunks[0].dataStart] & 0x0c, 0);
  });
});

describe("structure is validated; malformed files fail closed (422 RECEIPT_UNREADABLE)", () => {
  const unreadable = (buffer, type) => assert.equal(code(() => sanitizeReceipt(buffer, type)), "RECEIPT_UNREADABLE");

  test("truncated files", () => {
    const j = img.jpeg();
    unreadable(j.subarray(0, j.length - 2), "image/jpeg");
    const p = img.png();
    unreadable(p.subarray(0, p.length - 12), "image/png");
    const w = img.webp();
    unreadable(w.subarray(0, w.length - 4), "image/webp");
  });

  test("PNG: bad CRC, bad IHDR, data that doesn't inflate or doesn't match the size, bad filter byte", () => {
    const p = Buffer.from(img.png());
    p[p.length - 20] ^= 0xff; // inside IDAT → CRC mismatch
    unreadable(p, "image/png");
    unreadable(img.png({ ihdr: { depth: 3 } }), "image/png");
    unreadable(img.png({ ihdr: { colorType: 5 } }), "image/png");
    unreadable(img.png({ ihdr: { width: 0 } }), "image/png");
    unreadable(img.png({ ihdr: { width: 100000, height: 100000 } }), "image/png");
    unreadable(img.png({ ihdr: { colorType: 3 } }), "image/png"); // palette without PLTE
    unreadable(img.png({ raw: Buffer.alloc(5) }), "image/png"); // too little data
    unreadable(img.png({ raw: Buffer.alloc(4 * 3 * 3 + 3 + 50) }), "image/png"); // too much
    const badFilter = Buffer.alloc(3 * (1 + 4 * 3));
    badFilter[0] = 9;
    unreadable(img.png({ raw: badFilter }), "image/png");
    // IDAT that isn't zlib at all
    const parts = [img.png().subarray(0, 33), img.pngChunk("IDAT", Buffer.from("not zlib data")), img.pngChunk("IEND")];
    unreadable(Buffer.concat(parts), "image/png");
  });

  test("PNG: a decompression bomb is refused before inflating everything", () => {
    const width = 16000;
    const height = 3000; // 144 MB of RGB data > the raw-size cap
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 2;
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bomb = Buffer.concat([
      sig,
      img.pngChunk("IHDR", header),
      img.pngChunk("IDAT", zlib.deflateSync(Buffer.alloc(1024 * 1024))),
      img.pngChunk("IEND"),
    ]);
    unreadable(bomb, "image/png");
  });

  test("JPEG: no scan, frame/scan header mismatch, zero size, garbage between segments", () => {
    unreadable(img.jpeg({ scan: false }), "image/jpeg");
    unreadable(img.jpeg({ width: 0 }), "image/jpeg");
    unreadable(img.jpeg({ components: 2 }), "image/jpeg");
    const j = Buffer.from(img.jpeg());
    j[2 + 18] = 0x00; // break the APP0 → next marker boundary
    unreadable(j, "image/jpeg");
  });

  test("WebP: bad VP8L signature, zero-size RIFF, extra chunks in a simple file", () => {
    const w = Buffer.from(img.webp());
    w[20] = 0x00; // VP8L signature byte
    unreadable(w, "image/webp");
    const r = Buffer.from(img.webp());
    r.writeUInt32LE(4, 4);
    unreadable(r, "image/webp");
  });

  test("random bytes behind a valid signature never pass", () => {
    let seed = 7;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed & 0xff;
    };
    for (let i = 0; i < 300; i += 1) {
      const body = Buffer.from(Array.from({ length: 64 + (i % 200) }, next));
      for (const [head, type] of [
        [Buffer.from([0xff, 0xd8, 0xff]), "image/jpeg"],
        [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "image/png"],
      ]) {
        const result = code(() => sanitizeReceipt(Buffer.concat([head, body]), type));
        assert.equal(result, "RECEIPT_UNREADABLE");
      }
    }
  });
});
