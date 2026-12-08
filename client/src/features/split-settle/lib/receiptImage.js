/**
 * Receipt re-encoding in the browser (security §6, ADR-010/013: the FIRST
 * layer). Drawing the photo onto a canvas and exporting a new JPEG drops
 * EXIF/GPS and other metadata and shrinks large photos. The server still
 * detects the type from the bytes, strips metadata again and verifies the
 * result, so nothing here is trusted.
 */
export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
export const MAX_SIDE = 2000;
const QUALITY = 0.85; // money-ok: JPEG quality factor, not a money value

export const ACCEPT = "image/jpeg,image/png,image/webp";

/** Integer target size with the longest side ≤ MAX_SIDE (no Math rounding). */
export const targetSize = (width, height, maxSide = MAX_SIDE) => {
  const longest = width > height ? width : height;
  if (longest <= maxSide) return { width, height };
  const scale = (value) => {
    const product = value * maxSide;
    return (product - (product % longest)) / longest || 1;
  };
  return { width: scale(width), height: scale(height) };
};

const decode = async (file) => {
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(file, { imageOrientation: "from-image" });
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
};

/**
 * File → re-encoded JPEG File. Throws an Error with a user-facing message
 * when the image can't be read (e.g. HEIC in browsers without support).
 */
export const prepareReceipt = async (file) => {
  let bitmap;
  try {
    bitmap = await decode(file);
  } catch {
    throw new Error("This image couldn't be read. Upload a JPEG, PNG or WebP photo or screenshot.");
  }
  const { width, height } = targetSize(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff"; // transparent PNGs become white, not black
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  if (typeof bitmap.close === "function") bitmap.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
  if (!blob) throw new Error("This image couldn't be prepared for upload.");
  if (blob.size > MAX_RECEIPT_BYTES) throw new Error("This image is larger than 5 MB even after resizing.");
  const name = `${(file.name || "receipt").replace(/\.[^.]+$/, "")}.jpg`;
  return new File([blob], name, { type: "image/jpeg" });
};
