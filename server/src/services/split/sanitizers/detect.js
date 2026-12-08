/**
 * File type from the bytes (security §6.1): the declared type and the
 * file name are never trusted on their own.
 */
const startsWith = (buffer, bytes, offset = 0) =>
  buffer.length >= offset + bytes.length && bytes.every((byte, i) => buffer[offset + i] === byte);

const ascii = (buffer, start, end) => (buffer.length >= end ? buffer.toString("latin1", start, end) : "");

// ISO-BMFF brands used by HEIC/HEIF images (rejected in v1, C7)
const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);

/** "image/jpeg" | "image/png" | "image/webp" | "image/heic" | "application/pdf" | null */
const detectType = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (ascii(buffer, 0, 4) === "RIFF" && ascii(buffer, 8, 12) === "WEBP") return "image/webp";
  if (ascii(buffer, 4, 8) === "ftyp" && HEIF_BRANDS.has(ascii(buffer, 8, 12))) return "image/heic";
  if (ascii(buffer, 0, 5) === "%PDF-") return "application/pdf";
  return null;
};

module.exports = { detectType };
