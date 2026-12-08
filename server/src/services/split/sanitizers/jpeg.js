/**
 * JPEG metadata stripping (security §6.2, ADR-013). Works on the segment
 * structure; pixel data is copied byte for byte, never re-encoded.
 *
 * Kept: SOI, APP0 "JFIF", APP2 "ICC_PROFILE", APP14 "Adobe" (exactly the
 * 12-byte colour-transform block, needed for CMYK/YCCK colours), all
 * non-APP segments (DQT, DHT, SOFn, DRI, SOS + scan data, …), EOI.
 * Removed: APP1 (Exif, XMP), APP2 other than ICC (e.g. MPF with embedded
 * images), APP3–APP15 (IPTC/Photoshop "8BIM", …), COM, anything after EOI.
 * If the original Exif had an Orientation of 2–8, a newly built minimal
 * Exif segment with ONLY that tag is inserted, so photos don't rotate.
 *
 * Fail closed: any structural problem throws.
 */
const { MAX_DIMENSION, MAX_PIXELS } = require("./limits");

const NAME = "jpeg-segments";
const VERSION = 2;

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;
const COM = 0xfe;

const fail = (message) => {
  const error = new Error(`JPEG: ${message}`);
  error.receiptUnreadable = true;
  return error;
};

const isRst = (marker) => marker >= 0xd0 && marker <= 0xd7;
const isApp = (marker) => marker >= 0xe0 && marker <= 0xef;
const isSof = (marker) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

const hasPrefix = (buffer, start, end, text) =>
  end - start >= text.length && buffer.toString("latin1", start, start + text.length) === text;

/**
 * Splits a JPEG into parts: { kind: "segment", marker, start, end, dataStart }
 * or { kind: "scan", start, end } (entropy-coded data), ending with EOI.
 */
const walk = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== SOI) throw fail("missing SOI");
  const parts = [];
  let pos = 2;
  for (;;) {
    if (pos + 1 >= buffer.length) throw fail("truncated before EOI");
    if (buffer[pos] !== 0xff) throw fail("expected a marker");
    while (pos + 1 < buffer.length && buffer[pos + 1] === 0xff) pos += 1; // fill bytes
    if (pos + 1 >= buffer.length) throw fail("truncated marker");
    const marker = buffer[pos + 1];
    if (marker === EOI) {
      parts.push({ kind: "segment", marker, start: pos, end: pos + 2, dataStart: pos + 2 });
      return { parts, end: pos + 2 };
    }
    if (marker === SOI || marker === 0x00) throw fail("unexpected marker");
    if (isRst(marker) || marker === 0x01) {
      parts.push({ kind: "segment", marker, start: pos, end: pos + 2, dataStart: pos + 2 });
      pos += 2;
      continue;
    }
    if (pos + 4 > buffer.length) throw fail("truncated segment header");
    const length = buffer.readUInt16BE(pos + 2);
    if (length < 2) throw fail("bad segment length");
    const end = pos + 2 + length;
    if (end > buffer.length) throw fail("segment runs past the end");
    parts.push({ kind: "segment", marker, start: pos, end, dataStart: pos + 4 });
    pos = end;
    if (marker === SOS) {
      let p = pos;
      for (;;) {
        if (p + 1 >= buffer.length) throw fail("scan data runs past the end");
        if (buffer[p] === 0xff) {
          const next = buffer[p + 1];
          if (next === 0x00 || isRst(next)) {
            p += 2;
            continue;
          }
          if (next === 0xff) {
            p += 1;
            continue;
          }
          break;
        }
        p += 1;
      }
      parts.push({ kind: "scan", start: pos, end: p });
      pos = p;
    }
  }
};

/** Orientation (1–8) from an APP1 Exif segment, or null. */
const readOrientation = (buffer, part) => {
  const start = part.dataStart;
  if (!hasPrefix(buffer, start, part.end, "Exif\u0000\u0000")) return null;
  const tiff = buffer.subarray(start + 6, part.end);
  if (tiff.length < 8) return null;
  const order = tiff.toString("latin1", 0, 2);
  if (order !== "II" && order !== "MM") return null;
  const le = order === "II";
  const u16 = (offset) => (le ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset));
  const u32 = (offset) => (le ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset));
  if (u16(2) !== 42) return null;
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return null;
  const count = u16(ifd);
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return null;
    if (u16(entry) === 0x0112 && u16(entry + 2) === 3) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
};

/** APP1 segment holding a big-endian TIFF with one IFD entry: Orientation. */
const minimalExif = (orientation) => {
  const tiff = Buffer.alloc(26);
  tiff.write("MM", 0, "latin1");
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8); // one entry
  tiff.writeUInt16BE(0x0112, 10); // Orientation
  tiff.writeUInt16BE(3, 12); // SHORT
  tiff.writeUInt32BE(1, 14); // count
  tiff.writeUInt16BE(orientation, 18); // value (left-justified)
  tiff.writeUInt32BE(0, 22); // no next IFD
  const body = Buffer.concat([Buffer.from("Exif\u0000\u0000", "latin1"), tiff]);
  const header = Buffer.alloc(4);
  header[0] = 0xff;
  header[1] = APP1;
  header.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([header, body]);
};

const keepSegment = (buffer, part) => {
  const { marker, dataStart, end } = part;
  if (marker === COM) return false;
  if (!isApp(marker)) return true;
  if (marker === APP0) return hasPrefix(buffer, dataStart, end, "JFIF\u0000");
  if (marker === APP2) return hasPrefix(buffer, dataStart, end, "ICC_PROFILE\u0000");
  if (marker === APP14) return end - part.start === 16 && hasPrefix(buffer, dataStart, end, "Adobe");
  return false;
};

const sanitize = (buffer) => {
  const { parts } = walk(buffer);
  let orientation = null;
  const out = [Buffer.from([0xff, SOI])];
  let exifInserted = false;
  const insertExif = () => {
    if (!exifInserted && orientation && orientation !== 1) out.push(minimalExif(orientation));
    exifInserted = true;
  };
  for (const part of parts) {
    if (part.kind === "segment" && part.marker === APP1 && orientation === null) {
      orientation = readOrientation(buffer, part);
    }
  }
  let seenFirst = false;
  for (const part of parts) {
    if (part.kind === "scan") {
      out.push(buffer.subarray(part.start, part.end));
      continue;
    }
    if (!keepSegment(buffer, part)) continue;
    // the minimal Exif goes right after APP0 (or first, if there's no APP0)
    if (!seenFirst) {
      seenFirst = true;
      if (part.marker !== APP0) insertExif();
    }
    out.push(buffer.subarray(part.start, part.end));
    if (part.marker === APP0) insertExif();
  }
  return Buffer.concat(out);
};

/** Bytes that must not appear in any non-scan segment of a sanitized file. */
const FORBIDDEN_SIGNATURES = ["http://ns.adobe.com/xap", "<x:xmpmeta", "8BIM", "Photoshop", "MPF\u0000"];

/**
 * Independent check of a sanitized file: re-walks it and applies an
 * allow-list; the only APP1 allowed is exactly the minimal Orientation
 * segment; no metadata signatures outside the scan data.
 */
const verify = (buffer) => {
  const { parts, end } = walk(buffer);
  if (end !== buffer.length) throw fail("data after EOI");
  let sof = false;
  let sos = false;
  let scanBytes = 0;
  let components = 0;
  for (const part of parts) {
    if (part.kind === "scan") {
      scanBytes += part.end - part.start;
      continue;
    }
    const { marker } = part;
    if (isSof(marker)) {
      if (sof) throw fail("more than one frame header");
      sof = true;
      if (part.end - part.dataStart < 6) throw fail("short SOF");
      const precision = buffer[part.dataStart];
      const height = buffer.readUInt16BE(part.dataStart + 1);
      const width = buffer.readUInt16BE(part.dataStart + 3);
      components = buffer[part.dataStart + 5];
      if (![8, 12, 16].includes(precision)) throw fail("bad sample precision");
      if (![1, 3, 4].includes(components)) throw fail("bad component count");
      if (part.end - part.start !== 2 + 8 + 3 * components) throw fail("SOF length doesn't match its components");
      if (width === 0 || height === 0) throw fail("zero dimensions");
      if (width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) throw fail("image too large");
    }
    if (marker === SOS) {
      if (!sof) throw fail("scan before frame header");
      const count = buffer[part.dataStart];
      if (count < 1 || count > components || part.end - part.start !== 2 + 6 + 2 * count) throw fail("bad scan header");
      sos = true;
    }
    if (marker === COM) throw fail("comment left");
    if (marker === APP1) {
      const segment = buffer.subarray(part.start, part.end);
      const orientation = readOrientation(buffer, part);
      if (!orientation || !segment.equals(minimalExif(orientation))) throw fail("non-minimal Exif left");
      continue;
    }
    if (isApp(marker) && !keepSegment(buffer, part)) throw fail("metadata segment left");
    const text = buffer.toString("latin1", part.start, part.end);
    for (const signature of FORBIDDEN_SIGNATURES) {
      if (text.includes(signature)) throw fail("metadata signature left");
    }
  }
  if (!sof || !sos || scanBytes === 0) throw fail("no image data");
  return true;
};

module.exports = { name: NAME, version: VERSION, contentType: "image/jpeg", sanitize, verify, walk, readOrientation, minimalExif };
