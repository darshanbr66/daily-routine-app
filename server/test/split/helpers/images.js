/**
 * Generated image fixtures for the receipt tests (testing strategy §2.10).
 * Files are built byte by byte so every structure is known exactly:
 * valid PNG (real zlib data), structurally valid JPEG and WebP, each with
 * optional metadata carrying a SECRET marker that must never survive
 * sanitizing.
 */
const zlib = require("node:zlib");

const { crc32 } = require("../../../src/services/split/sanitizers/png");

const SECRET = "GPS-SECRET-12.9716N-77.5946E";

/* ------------------------------------------------------------------ */
/* PNG                                                                 */
/* ------------------------------------------------------------------ */

const pngChunk = (type, data = Buffer.alloc(0)) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
  return out;
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * RGB 8-bit PNG. Options: metadata (tEXt, eXIf, tIME, private chunk and
 * trailing bytes), raw (override the decompressed data), ihdr (patch).
 */
const png = ({ width = 4, height = 3, metadata = false, raw = null, ihdr = {}, padding = 0 } = {}) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(ihdr.width ?? width, 0);
  header.writeUInt32BE(ihdr.height ?? height, 4);
  header[8] = ihdr.depth ?? 8;
  header[9] = ihdr.colorType ?? 2;
  header[10] = 0;
  header[11] = 0;
  header[12] = ihdr.interlace ?? 0;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width * 3; x += 1) row[1 + x] = (x * 37 + y * 11) & 0xff;
    rows.push(row);
  }
  const data = raw || Buffer.concat(rows);
  const parts = [PNG_SIGNATURE, pngChunk("IHDR", header)];
  if (metadata) {
    parts.push(pngChunk("tEXt", Buffer.from(`Comment\u0000${SECRET}`, "latin1")));
    parts.push(pngChunk("eXIf", Buffer.from(`MM\u0000*${SECRET}`, "latin1")));
    parts.push(pngChunk("tIME", Buffer.from([0x07, 0xea, 12, 8, 10, 0, 0])));
    parts.push(pngChunk("prVt", Buffer.from(SECRET, "latin1")));
  }
  parts.push(pngChunk("IDAT", zlib.deflateSync(data)));
  if (padding > 0) parts.push(pngChunk("tEXt", Buffer.concat([Buffer.from("Pad\u0000", "latin1"), Buffer.alloc(padding, 0x41)])));
  parts.push(pngChunk("IEND"));
  if (metadata) parts.push(Buffer.from(`trailing ${SECRET}`, "latin1"));
  return Buffer.concat(parts);
};

/* ------------------------------------------------------------------ */
/* JPEG                                                                */
/* ------------------------------------------------------------------ */

const segment = (marker, body) => {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};

/** Little-endian TIFF: IFD0 { Orientation, GPS pointer } + GPS IFD + secret text. */
const exifBody = (orientation) => {
  const tiff = Buffer.alloc(80);
  tiff.write("II", 0, "latin1");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(2, 8);
  // Orientation
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  // GPSInfo IFD pointer → 38
  tiff.writeUInt16LE(0x8825, 22);
  tiff.writeUInt16LE(4, 24);
  tiff.writeUInt32LE(1, 26);
  tiff.writeUInt32LE(38, 30);
  tiff.writeUInt32LE(0, 34);
  // GPS IFD: GPSLatitudeRef "N"
  tiff.writeUInt16LE(1, 38);
  tiff.writeUInt16LE(0x0001, 40);
  tiff.writeUInt16LE(2, 42);
  tiff.writeUInt32LE(2, 44);
  tiff.write("N\u0000", 48, "latin1");
  tiff.writeUInt32LE(0, 52);
  return Buffer.concat([Buffer.from("Exif\u0000\u0000", "latin1"), tiff, Buffer.from(SECRET, "latin1")]);
};

/**
 * Baseline JPEG structure. Options: metadata (Exif with GPS + orientation,
 * XMP, IPTC/Photoshop, COM, MPF, trailing data), orientation, size.
 */
const jpeg = ({ width = 2, height = 2, metadata = false, orientation = 6, components = 3, padding = 0, scan = true } = {}) => {
  const parts = [Buffer.from([0xff, 0xd8])];
  parts.push(segment(0xe0, Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00])));
  if (metadata) {
    parts.push(segment(0xe1, exifBody(orientation)));
    parts.push(segment(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\u0000<x:xmpmeta>${SECRET}</x:xmpmeta>`, "latin1")));
    parts.push(segment(0xe2, Buffer.from(`MPF\u0000${SECRET}`, "latin1")));
    parts.push(segment(0xed, Buffer.from(`Photoshop 3.0\u00008BIM${SECRET}`, "latin1")));
    parts.push(segment(0xfe, Buffer.from(`comment ${SECRET}`, "latin1")));
  }
  parts.push(segment(0xe2, Buffer.concat([Buffer.from("ICC_PROFILE\u0000\u0001\u0001", "latin1"), Buffer.alloc(16, 7)])));
  parts.push(segment(0xdb, Buffer.concat([Buffer.from([0x00]), Buffer.alloc(64, 1)])));
  const sof = Buffer.alloc(6 + 3 * components);
  sof[0] = 8;
  sof.writeUInt16BE(height, 1);
  sof.writeUInt16BE(width, 3);
  sof[5] = components;
  for (let i = 0; i < components; i += 1) {
    sof[6 + i * 3] = i + 1;
    sof[7 + i * 3] = 0x11;
    sof[8 + i * 3] = 0;
  }
  parts.push(segment(0xc0, sof));
  parts.push(segment(0xc4, Buffer.concat([Buffer.from([0x00]), Buffer.from([1, ...Array(15).fill(0)]), Buffer.from([0])])));
  const sos = Buffer.alloc(1 + 2 * components + 3);
  sos[0] = components;
  for (let i = 0; i < components; i += 1) {
    sos[1 + i * 2] = i + 1;
    sos[2 + i * 2] = 0;
  }
  sos[1 + 2 * components] = 0;
  sos[2 + 2 * components] = 0x3f;
  sos[3 + 2 * components] = 0;
  parts.push(segment(0xda, sos));
  if (scan) parts.push(Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78]));
  if (padding > 0) parts.push(Buffer.alloc(padding, 0x11));
  parts.push(Buffer.from([0xff, 0xd9]));
  if (metadata) parts.push(Buffer.from(`trailing ${SECRET}`, "latin1"));
  return Buffer.concat(parts);
};

/* ------------------------------------------------------------------ */
/* WebP                                                                */
/* ------------------------------------------------------------------ */

const riffChunk = (type, data) => {
  const head = Buffer.alloc(8);
  head.write(type, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
};

const vp8l = (width, height) => {
  const data = Buffer.alloc(12, 0x55);
  data[0] = 0x2f;
  data.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 1);
  return riffChunk("VP8L", data);
};

/** Lossless WebP: simple (one VP8L chunk) or extended with EXIF/XMP. */
const webp = ({ width = 3, height = 2, metadata = false } = {}) => {
  const chunks = [];
  if (metadata) {
    const vp8x = Buffer.alloc(10);
    vp8x[0] = 0x08 | 0x04; // EXIF + XMP flags
    vp8x.writeUIntLE(width - 1, 4, 3);
    vp8x.writeUIntLE(height - 1, 7, 3);
    chunks.push(riffChunk("VP8X", vp8x));
  }
  chunks.push(vp8l(width, height));
  if (metadata) {
    chunks.push(riffChunk("EXIF", Buffer.from(`II*\u0000${SECRET}`, "latin1")));
    chunks.push(riffChunk("XMP ", Buffer.from(`<x:xmpmeta>${SECRET}</x:xmpmeta>`, "latin1")));
  }
  const payload = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(payload.length + 4, 4);
  header.write("WEBP", 8, "latin1");
  const out = Buffer.concat([header, payload]);
  return metadata ? Buffer.concat([out, Buffer.from(`trailing ${SECRET}`, "latin1")]) : out;
};

/* ------------------------------------------------------------------ */
/* Things that are not supported images                                */
/* ------------------------------------------------------------------ */

const pdf = () => Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`, "latin1");

const heic = () => {
  const box = Buffer.alloc(32);
  box.writeUInt32BE(24, 0);
  box.write("ftypheic", 4, "latin1");
  return box;
};

const containsSecret = (buffer) => buffer.toString("latin1").includes(SECRET);

/* ------------------------------------------------------------------ */
/* REAL images (decodable by libvips) for the full pipeline (ADR-021)  */
/* ------------------------------------------------------------------ */

const sharp = require("sharp");

const bases = { jpeg: new Map(), png: new Map(), webp: new Map() };
const HEIGHT = 10;

/** A small real image with a gradient so every width differs. */
const makeBase = async (format, width, height = HEIGHT) => {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 7 + width * 13) & 0xff;
  const image = sharp(raw, { raw: { width, height, channels: 3 } });
  if (format === "jpeg") return image.jpeg({ quality: 90 }).toBuffer();
  if (format === "png") return image.png().toBuffer();
  return image.webp({ quality: 90 }).toBuffer();
};

/** Must be awaited once (in before()) before the sync builders are used. */
const prepare = async () => {
  for (let width = 2; width <= 24; width += 1) {
    for (const format of ["jpeg", "png", "webp"]) bases[format].set(width, await makeBase(format, width));
  }
};

const base = (format, width) => {
  const found = bases[format].get(width);
  if (!found) throw new Error(`images.prepare() first (or width ${width} not prepared)`);
  return found;
};

/** Real JPEG; metadata: Exif with GPS + Orientation, XMP, MPF, Photoshop/IPTC, COM, trailing data. */
const realJpeg = ({ width = 8, metadata = false, orientation = 6, padding = 0 } = {}) => {
  const img = base("jpeg", width);
  const parts = [img.subarray(0, 2)];
  if (metadata) {
    parts.push(segment(0xe1, exifBody(orientation)));
    parts.push(segment(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\u0000<x:xmpmeta>${SECRET}</x:xmpmeta>`, "latin1")));
    parts.push(segment(0xe2, Buffer.from(`MPF\u0000${SECRET}`, "latin1")));
    parts.push(segment(0xed, Buffer.from(`Photoshop 3.0\u00008BIM${SECRET}`, "latin1")));
    parts.push(segment(0xfe, Buffer.from(`comment ${SECRET}`, "latin1")));
  }
  parts.push(img.subarray(2));
  if (metadata) parts.push(Buffer.from(`trailing ${SECRET}`, "latin1"));
  if (padding > 0) parts.push(Buffer.alloc(padding, 0x11));
  return Buffer.concat(parts);
};

/** Real PNG; metadata: tEXt, eXIf, tIME, private chunk after IHDR + trailing data. */
const realPng = ({ width = 8, metadata = false } = {}) => {
  const img = base("png", width);
  if (!metadata) return img;
  return Buffer.concat([
    img.subarray(0, 33), // signature + IHDR
    pngChunk("tEXt", Buffer.from(`Comment\u0000${SECRET}`, "latin1")),
    pngChunk("eXIf", Buffer.from(`MM\u0000*${SECRET}`, "latin1")),
    pngChunk("tIME", Buffer.from([0x07, 0xea, 12, 8, 10, 0, 0])),
    pngChunk("prVt", Buffer.from(SECRET, "latin1")),
    img.subarray(33),
    Buffer.from(`trailing ${SECRET}`, "latin1"),
  ]);
};

/** Real lossy WebP; metadata: extended format with VP8X flags, EXIF and XMP chunks + trailing data. */
const realWebp = ({ width = 8, metadata = false } = {}) => {
  const img = base("webp", width);
  if (!metadata) return img;
  const bitstream = img.subarray(12); // the single VP8 chunk of the simple format
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x08 | 0x04;
  vp8x.writeUIntLE(width - 1, 4, 3);
  vp8x.writeUIntLE(HEIGHT - 1, 7, 3);
  const payload = Buffer.concat([
    riffChunk("VP8X", vp8x),
    bitstream,
    riffChunk("EXIF", Buffer.from(`II*\u0000${SECRET}`, "latin1")),
    riffChunk("XMP ", Buffer.from(`<x:xmpmeta>${SECRET}</x:xmpmeta>`, "latin1")),
  ]);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(payload.length + 4, 4);
  header.write("WEBP", 8, "latin1");
  return Buffer.concat([header, payload, Buffer.from(`trailing ${SECRET}`, "latin1")]);
};

/** A large real JPEG (noise-free gradient, compresses well). */
const largeJpeg = (width, height) =>
  sharp({ create: { width, height, channels: 3, background: { r: 30, g: 120, b: 200 } } })
    .jpeg({ quality: 80 })
    .toBuffer();

/**
 * Real JPEG whose entropy-coded data is cut in half but which still ends
 * with EOI: structurally valid (passes the segment walker), corrupt pixels.
 */
const corruptJpeg = (width = 24) => {
  const img = base("jpeg", width);
  const sos = img.lastIndexOf(Buffer.from([0xff, 0xda]));
  const scanStart = sos + 2 + img.readUInt16BE(sos + 2);
  const scanEnd = img.length - 2;
  const half = scanStart + Math.max(1, (scanEnd - scanStart) >> 1);
  return Buffer.concat([img.subarray(0, half), Buffer.from([0xff, 0xd9])]);
};

/** Real WebP whose VP8 bitstream is truncated, with chunk and RIFF sizes fixed up (structurally valid). */
const corruptWebp = (width = 24) => {
  const img = base("webp", width);
  const size = img.readUInt32LE(16);
  const keep = 10 + ((size - 10) >> 2); // frame header + a quarter of the partitions
  const data = Buffer.from(img.subarray(20, 20 + keep));
  return riffWrap([riffChunk("VP8 ", data)]);
};

const riffWrap = (chunks) => {
  const payload = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(payload.length + 4, 4);
  header.write("WEBP", 8, "latin1");
  return Buffer.concat([header, payload]);
};

/** PNG header claiming width × height with a tiny IDAT (decompression bomb by header). */
const bombPng = (width, height) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([PNG_SIGNATURE, pngChunk("IHDR", header), pngChunk("IDAT", zlib.deflateSync(Buffer.alloc(1024))), pngChunk("IEND")]);
};

/** JPEG header (SOF) claiming width × height on top of a real tiny image. */
const bombJpeg = (width, height) => {
  const img = Buffer.from(base("jpeg", 8));
  for (let i = 2; i < img.length - 9; i += 1) {
    if (img[i] === 0xff && img[i + 1] >= 0xc0 && img[i + 1] <= 0xc2) {
      img.writeUInt16BE(height, i + 5);
      img.writeUInt16BE(width, i + 7);
      return img;
    }
  }
  throw new Error("no SOF");
};

module.exports = {
  SECRET,
  // real, decodable images (need `await prepare()`)
  prepare,
  jpeg: realJpeg,
  png: realPng,
  webp: realWebp,
  largeJpeg,
  corruptJpeg,
  corruptWebp,
  bombPng,
  bombJpeg,
  // byte-built, structurally valid fixtures for the structural sanitizer tests
  structural: { jpeg, png, webp },
  pdf,
  heic,
  pngChunk,
  containsSecret,
};
