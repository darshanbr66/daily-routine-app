/**
 * PNG metadata stripping (security §6.2, ADR-013). Chunk-level allow-list;
 * image data is copied byte for byte.
 *
 * Kept: IHDR, PLTE, IDAT, IEND, tRNS, cHRM, gAMA, iCCP, sBIT, sRGB, bKGD,
 * pHYs. Removed: everything else (tEXt, zTXt, iTXt, eXIf, tIME, private
 * and unknown chunks, APNG frames — the default image stays), and any
 * bytes after IEND. Every chunk's CRC is checked. Fail closed.
 */
const zlib = require("node:zlib");

const { MAX_DIMENSION, MAX_PIXELS } = require("./limits");

const NAME = "png-chunks";
const VERSION = 2;

// Decompressed image data above this is refused (decompression bombs).
const MAX_RAW_BYTES = 128 * 1024 * 1024;

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "cHRM", "gAMA", "iCCP", "sBIT", "sRGB", "bKGD", "pHYs"]);

const fail = (message) => {
  const error = new Error(`PNG: ${message}`);
  error.receiptUnreadable = true;
  return error;
};

// CRC-32 (ISO-HDLC), table-driven; values kept as signed 32-bit integers
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

const crc32 = (buffer, start, end) => {
  let c = -1;
  for (let i = start; i < end; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return c ^ -1;
};

/** Chunks: { type, start, end } where start..end includes length, type, data and CRC. */
const walk = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < SIGNATURE.length + 12 || !buffer.subarray(0, 8).equals(SIGNATURE)) {
    throw fail("bad signature");
  }
  const chunks = [];
  let pos = 8;
  for (;;) {
    if (pos + 12 > buffer.length) throw fail("truncated before IEND");
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString("latin1", pos + 4, pos + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) throw fail("bad chunk type");
    const dataEnd = pos + 8 + length;
    if (length > buffer.length || dataEnd + 4 > buffer.length) throw fail("chunk runs past the end");
    if (crc32(buffer, pos + 4, dataEnd) !== buffer.readInt32BE(dataEnd)) throw fail("bad CRC");
    chunks.push({ type, start: pos, end: dataEnd + 4, length });
    pos = dataEnd + 4;
    if (type === "IEND") return { chunks, end: pos };
  }
};

const sanitize = (buffer) => {
  const { chunks } = walk(buffer);
  return Buffer.concat([SIGNATURE, ...chunks.filter((c) => KEEP.has(c.type)).map((c) => buffer.subarray(c.start, c.end))]);
};

// colour type → { channels, allowed bit depths } (PNG spec §11.2.2)
const COLOR_TYPES = new Map([
  [0, { channels: 1, depths: [1, 2, 4, 8, 16] }],
  [2, { channels: 3, depths: [8, 16] }],
  [3, { channels: 1, depths: [1, 2, 4, 8] }],
  [4, { channels: 2, depths: [8, 16] }],
  [6, { channels: 4, depths: [8, 16] }],
]);

// Adam7 passes: [x start, y start, x step, y step]
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

const ceilDiv = (a, b) => (a + b - 1 - ((a + b - 1) % b)) / b;
const bytesPerRow = (width, bits) => ceilDiv(width * bits, 8);

/** [{ width, height }] of the reduced images that hold scanlines. */
const passes = (width, height, interlaced) => {
  if (!interlaced) return [{ width, height }];
  return ADAM7.map(([x0, y0, dx, dy]) => ({
    width: width > x0 ? ceilDiv(width - x0, dx) : 0,
    height: height > y0 ? ceilDiv(height - y0, dy) : 0,
  })).filter((p) => p.width > 0 && p.height > 0);
};

const readHeader = (buffer, chunk) => {
  const at = chunk.start + 8;
  const header = {
    width: buffer.readUInt32BE(at),
    height: buffer.readUInt32BE(at + 4),
    depth: buffer[at + 8],
    colorType: buffer[at + 9],
    compression: buffer[at + 10],
    filter: buffer[at + 11],
    interlace: buffer[at + 12],
  };
  const color = COLOR_TYPES.get(header.colorType);
  if (!color || !color.depths.includes(header.depth)) throw fail("invalid colour type / bit depth");
  if (header.compression !== 0 || header.filter !== 0 || header.interlace > 1) throw fail("invalid IHDR method");
  if (header.width === 0 || header.height === 0) throw fail("zero dimensions");
  if (header.width > MAX_DIMENSION || header.height > MAX_DIMENSION || header.width * header.height > MAX_PIXELS) {
    throw fail("image too large");
  }
  return { ...header, bits: color.channels * header.depth };
};

/**
 * Structural verification of a sanitized PNG: chunk allow-list and order,
 * a valid IHDR, PLTE where required, consecutive IDATs that inflate to
 * EXACTLY the size the header implies, and valid scanline filter bytes.
 */
const verify = (buffer) => {
  const { chunks, end } = walk(buffer);
  if (end !== buffer.length) throw fail("data after IEND");
  if (chunks[0].type !== "IHDR" || chunks[0].length !== 13) throw fail("IHDR must come first");
  for (const chunk of chunks) if (!KEEP.has(chunk.type)) throw fail(`metadata chunk ${chunk.type} left`);
  if (chunks.filter((c) => c.type === "IHDR").length !== 1) throw fail("more than one IHDR");
  const last = chunks[chunks.length - 1];
  if (last.type !== "IEND" || last.length !== 0) throw fail("bad IEND");
  const header = readHeader(buffer, chunks[0]);

  const idatIndexes = chunks.map((c, i) => (c.type === "IDAT" ? i : -1)).filter((i) => i >= 0);
  if (idatIndexes.length === 0) throw fail("no image data");
  if (idatIndexes[idatIndexes.length - 1] - idatIndexes[0] !== idatIndexes.length - 1) throw fail("IDAT chunks not consecutive");
  const plte = chunks.findIndex((c) => c.type === "PLTE");
  if (header.colorType === 3 && (plte < 0 || plte > idatIndexes[0])) throw fail("palette image without PLTE");
  if (plte >= 0 && (chunks[plte].length === 0 || chunks[plte].length % 3 !== 0 || chunks[plte].length > 768)) throw fail("bad PLTE");

  const reduced = passes(header.width, header.height, header.interlace === 1);
  let expected = 0;
  for (const p of reduced) expected += p.height * (1 + bytesPerRow(p.width, header.bits));
  if (expected > MAX_RAW_BYTES) throw fail("image data too large");

  const compressed = Buffer.concat(idatIndexes.map((i) => buffer.subarray(chunks[i].start + 8, chunks[i].end - 4)));
  let raw;
  try {
    raw = zlib.inflateSync(compressed, { maxOutputLength: expected + 1 });
  } catch {
    throw fail("image data doesn't decompress");
  }
  if (raw.length !== expected) throw fail("image data size doesn't match the header");
  let pos = 0;
  for (const p of reduced) {
    const row = 1 + bytesPerRow(p.width, header.bits);
    for (let y = 0; y < p.height; y += 1) {
      if (raw[pos] > 4) throw fail("bad scanline filter");
      pos += row;
    }
  }
  return true;
};

module.exports = { name: NAME, version: VERSION, contentType: "image/png", sanitize, verify, walk, crc32 };
