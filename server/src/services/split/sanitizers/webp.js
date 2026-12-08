/**
 * WebP metadata stripping (security §6.2, ADR-013). RIFF chunk allow-list;
 * image data is copied byte for byte.
 *
 * Kept: VP8, VP8L, VP8X (EXIF and XMP flags cleared), ALPH, ANIM, ANMF,
 * ICCP. Removed: EXIF, "XMP ", unknown chunks, bytes after the RIFF
 * payload. The RIFF size is rewritten. Fail closed.
 */
const { MAX_DIMENSION, MAX_PIXELS } = require("./limits");

const NAME = "webp-riff";
const VERSION = 2;

const KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);
const FLAG_EXIF = 0x08;
const FLAG_XMP = 0x04;

const fail = (message) => {
  const error = new Error(`WebP: ${message}`);
  error.receiptUnreadable = true;
  return error;
};

/** Chunks: { type, start, end (incl. padding), dataStart, size }. */
const walk = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20) throw fail("too short");
  if (buffer.toString("latin1", 0, 4) !== "RIFF" || buffer.toString("latin1", 8, 12) !== "WEBP") throw fail("bad header");
  const riffEnd = 8 + buffer.readUInt32LE(4);
  if (riffEnd > buffer.length || riffEnd < 20) throw fail("bad RIFF size");
  const chunks = [];
  let pos = 12;
  while (pos < riffEnd) {
    if (pos + 8 > riffEnd) throw fail("truncated chunk header");
    const type = buffer.toString("latin1", pos, pos + 4);
    const size = buffer.readUInt32LE(pos + 4);
    const dataEnd = pos + 8 + size;
    const end = dataEnd + (size & 1);
    if (dataEnd > riffEnd || end > riffEnd) throw fail("chunk runs past the end");
    chunks.push({ type, start: pos, end, dataStart: pos + 8, size });
    pos = end;
  }
  if (chunks.length === 0) throw fail("no chunks");
  return { chunks, riffEnd };
};

const checkSize = (width, height) => {
  if (width === 0 || height === 0) throw fail("zero dimensions");
  if (width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) throw fail("image too large");
};

/** [width, height] from a VP8 (lossy key frame) or VP8L (lossless) bitstream header. */
const bitstreamSize = (buffer, chunk) => {
  const at = chunk.dataStart;
  if (chunk.type === "VP8 ") {
    if (chunk.size < 10) throw fail("short VP8 bitstream");
    if ((buffer[at] & 1) !== 0) throw fail("VP8 bitstream is not a key frame");
    if (buffer[at + 3] !== 0x9d || buffer[at + 4] !== 0x01 || buffer[at + 5] !== 0x2a) throw fail("bad VP8 start code");
    return [buffer.readUInt16LE(at + 6) & 0x3fff, buffer.readUInt16LE(at + 8) & 0x3fff];
  }
  if (chunk.size < 5 || buffer[at] !== 0x2f) throw fail("bad VP8L signature");
  const bits = buffer.readUInt32LE(at + 1);
  if (bits >>> 29 !== 0) throw fail("bad VP8L version");
  return [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)];
};

const sanitize = (buffer) => {
  const { chunks } = walk(buffer);
  const kept = chunks
    .filter((c) => KEEP.has(c.type))
    .map((c) => {
      const bytes = Buffer.from(buffer.subarray(c.start, c.end));
      if (c.type === "VP8X") {
        if (c.size < 10) throw fail("short VP8X");
        bytes[8] = bytes[8] & ~(FLAG_EXIF | FLAG_XMP) & 0xff;
      }
      return bytes;
    });
  const payload = Buffer.concat(kept);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(payload.length + 4, 4);
  header.write("WEBP", 8, "latin1");
  return Buffer.concat([header, payload]);
};

const verify = (buffer) => {
  const { chunks, riffEnd } = walk(buffer);
  if (riffEnd !== buffer.length) throw fail("data after the RIFF payload");
  let image = false;
  for (const chunk of chunks) {
    if (!KEEP.has(chunk.type)) throw fail(`metadata chunk ${chunk.type.trim()} left`);
    if (chunk.type === "VP8X" && (buffer[chunk.dataStart] & (FLAG_EXIF | FLAG_XMP)) !== 0) throw fail("metadata flags left");
    if (chunk.type === "VP8 " || chunk.type === "VP8L" || chunk.type === "ANMF") image = true;
  }
  if (!image) throw fail("no image data");
  const first = chunks[0];
  if (first.type === "VP8 " || first.type === "VP8L") {
    // simple format: exactly one bitstream chunk
    if (chunks.length !== 1) throw fail("simple WebP with extra chunks");
    checkSize(...bitstreamSize(buffer, first));
  } else if (first.type === "VP8X") {
    if (first.size !== 10) throw fail("bad VP8X size");
    const width = 1 + buffer.readUIntLE(first.dataStart + 4, 3);
    const height = 1 + buffer.readUIntLE(first.dataStart + 7, 3);
    checkSize(width, height);
    for (const chunk of chunks.slice(1)) {
      if (chunk.type === "VP8X") throw fail("more than one VP8X");
      if (chunk.type === "VP8 " || chunk.type === "VP8L") checkSize(...bitstreamSize(buffer, chunk));
    }
  } else {
    throw fail("bad first chunk");
  }
  return true;
};

module.exports = { name: NAME, version: VERSION, contentType: "image/webp", sanitize, verify, walk };
