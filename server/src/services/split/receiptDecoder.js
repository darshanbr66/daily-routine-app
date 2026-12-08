const os = require("node:os");

const sharp = require("sharp");

const { SplitError } = require("../../utils/split/SplitError");

/**
 * Receipt pixel decoding and re-encoding with sharp/libvips (ADR-021,
 * security §6.5).
 *
 * Every upload is fully decoded and re-encoded; ONLY the re-encoded output
 * is ever stored. Re-encoding drops all metadata (EXIF/GPS, XMP, IPTC, ICC,
 * comments) by construction — sharp writes none unless asked to — after
 * the EXIF orientation is applied to the pixels.
 *
 *   input  : ≤ 50 000 000 pixels (checked from the header BEFORE decoding:
 *            decompression bombs never allocate), first frame only,
 *            libvips "failOn: warning" (truncated or corrupt data → refused),
 *            20 s per image
 *   output : longest side ≤ 4000 px, never enlarged
 *            JPEG → JPEG, WebP → JPEG (flattened on white), PNG → PNG
 *
 * Concurrency: decodes are limited per process by a semaphore sized from
 * the machine's memory and the number of app processes (see `limits()`),
 * with a bounded wait queue; beyond it uploads get 503 TRY_AGAIN instead of
 * piling up buffers. libvips' own thread pool is limited to 1 thread per
 * image and its operation cache is off, so memory is released after each
 * upload.
 */
const MAX_INPUT_PIXELS = 50_000_000;
const MAX_OUTPUT_SIDE = 4000;
const TIMEOUT_SECONDS = 20;
const JPEG_QUALITY = 85;
const MB = 1024 * 1024;
// Conservative peak per decode: a 50 MP RGBA frame (200 MB) + resize and output buffers.
const BYTES_PER_DECODE = 320 * MB;
const MEMORY_SHARE_DIVISOR = 4; // receipts may use at most a quarter of the memory
const DEFAULT_QUEUE = 8;

sharp.cache(false);
sharp.concurrency(1);

const positiveInt = (name) => {
  const raw = process.env[name] || "";
  return /^[1-9][0-9]{0,6}$/.test(raw) ? Number(raw) : null;
};

const intDiv = (a, b) => Number(BigInt(a) / BigInt(b));

/**
 * Decode slots for THIS process:
 *   SPLIT_RECEIPT_DECODE_CONCURRENCY  explicit slots (wins)
 *   SPLIT_RECEIPT_MEMORY_MB           memory of the VPS/container (default: os.totalmem())
 *   SPLIT_APP_PROCESSES               app processes sharing it (PM2/cluster instances; default 1)
 * slots = clamp(⌊(memory ÷ 4) ÷ processes ÷ 320 MB⌋, 1, CPU count)
 *   1 GB VPS, 1 process → 1   ·   4 GB, 2 processes → 1   ·   8 GB, 1 process → 6 (≤ CPUs)
 */
const limits = () => {
  const memoryBytes = (positiveInt("SPLIT_RECEIPT_MEMORY_MB") || intDiv(os.totalmem(), MB)) * MB;
  const processes = positiveInt("SPLIT_APP_PROCESSES") || 1;
  const cpus = Math.max(1, os.cpus().length);
  const derived = intDiv(intDiv(intDiv(memoryBytes, MEMORY_SHARE_DIVISOR), processes), BYTES_PER_DECODE);
  const slots = positiveInt("SPLIT_RECEIPT_DECODE_CONCURRENCY") || Math.min(cpus, Math.max(1, derived));
  return { slots, queue: positiveInt("SPLIT_RECEIPT_DECODE_QUEUE") || DEFAULT_QUEUE, memoryBytes, processes };
};

/* ------------------------------------------------------------------ */
/* Semaphore                                                           */
/* ------------------------------------------------------------------ */

let active = 0;
let maxActive = 0;
const waiting = [];

const busy = () =>
  new SplitError(503, "TRY_AGAIN", "Receipt processing is busy. Please try again in a moment.");

const acquire = async () => {
  const { slots, queue } = limits();
  if (active < slots) {
    active += 1;
    maxActive = Math.max(maxActive, active);
    return;
  }
  if (waiting.length >= queue) throw busy();
  await new Promise((resolve) => waiting.push(resolve));
  // the releasing upload handed its slot over: `active` is unchanged
  maxActive = Math.max(maxActive, active);
};

const release = () => {
  const next = waiting.shift();
  if (next) next();
  else active -= 1;
};

/** Test helper: observed concurrency since the last reset. */
const stats = () => ({ active, waiting: waiting.length, maxActive, ...limits() });
const resetStats = () => {
  maxActive = active;
};

/* ------------------------------------------------------------------ */
/* Decode → re-encode                                                  */
/* ------------------------------------------------------------------ */

const FORMATS = Object.freeze({ "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp" });

const unreadable = (message, cause) => {
  const error = new Error(`decode: ${message}${cause ? ` (${cause.message})` : ""}`);
  error.receiptUnreadable = true;
  return error;
};

const tooLarge = () => {
  const error = new Error("decode: image larger than 50 megapixels");
  error.receiptTooLarge = true;
  return error;
};

const inputOptions = { limitInputPixels: MAX_INPUT_PIXELS, failOn: "warning", sequentialRead: true, pages: 1 };

/** Test hook: delay inside a slot, to observe concurrency deterministically. */
let testDelayMs = 0;
const setTestDelay = (ms) => {
  if (process.env.NODE_ENV !== "test") throw new Error("Test hook is only available in tests.");
  testDelayMs = ms;
};

/**
 * @param {Buffer} buffer      bytes already identified as `contentType`
 * @param {string} contentType "image/jpeg" | "image/png" | "image/webp"
 * @returns {{ buffer, contentType, width, height }}
 */
const reencode = async (buffer, contentType) => {
  const expected = FORMATS[contentType];
  if (!expected) throw unreadable(`unsupported type ${contentType}`);
  await acquire();
  try {
    if (testDelayMs) await new Promise((resolve) => setTimeout(resolve, testDelayMs));
    let meta;
    try {
      meta = await sharp(buffer, inputOptions).metadata();
    } catch (error) {
      if (/pixel limit/i.test(error.message)) throw tooLarge();
      throw unreadable("header", error);
    }
    if (meta.format !== expected) throw unreadable(`format ${meta.format} ≠ ${expected}`);
    if (!meta.width || !meta.height) throw unreadable("no dimensions");
    if (meta.width * meta.height > MAX_INPUT_PIXELS) throw tooLarge();

    let pipeline = sharp(buffer, inputOptions)
      .timeout({ seconds: TIMEOUT_SECONDS })
      .rotate() // apply EXIF orientation to the pixels; the tag itself is not written
      .resize({ width: MAX_OUTPUT_SIDE, height: MAX_OUTPUT_SIDE, fit: "inside", withoutEnlargement: true });
    let outType;
    if (expected === "png") {
      pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
      outType = "image/png";
    } else {
      pipeline = pipeline.flatten({ background: "#ffffff" }).jpeg({ quality: JPEG_QUALITY, chromaSubsampling: "4:2:0" });
      outType = "image/jpeg";
    }
    let out;
    try {
      out = await pipeline.toBuffer({ resolveWithObject: true });
    } catch (error) {
      if (/pixel limit/i.test(error.message)) throw tooLarge();
      throw unreadable("pixels", error);
    }
    if (out.info.width > MAX_OUTPUT_SIDE || out.info.height > MAX_OUTPUT_SIDE) throw unreadable("output too large");
    return { buffer: out.data, contentType: outType, width: out.info.width, height: out.info.height };
  } finally {
    release();
  }
};

module.exports = {
  reencode,
  limits,
  stats,
  resetStats,
  setTestDelay,
  MAX_INPUT_PIXELS,
  MAX_OUTPUT_SIDE,
  BYTES_PER_DECODE,
  name: "sharp-reencode",
  version: 1,
  libvips: sharp.versions.vips,
};
