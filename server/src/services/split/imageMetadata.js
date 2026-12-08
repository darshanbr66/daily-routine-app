const { SplitError } = require("../../utils/split/SplitError");
const { SANITIZERS, SUPPORTED_TYPES } = require("./sanitizers");
const { detectType } = require("./sanitizers/detect");
const decoder = require("./receiptDecoder");

/**
 * Receipt image pipeline (security §6.1–6.5, ADR-013, ADR-021):
 *   1. declared type allowed → the bytes identify the same type
 *   2. structural sanitize + verify (cheap pre-filter, fails closed)
 *   3. FULL decode and re-encode with sharp/libvips (≤ 50 MP in,
 *      ≤ 4000 px out, corrupt data refused, metadata dropped)
 *   4. structural verify of the re-encoded output
 * → { buffer, contentType, sanitizer }. Only the output of step 3 is ever
 * stored. Any failure is a 4xx and nothing is stored.
 */
const SUPPORTED_TEXT = "JPEG, PNG or WebP";

const heicError = () =>
  new SplitError(
    422,
    "UNSUPPORTED_IMAGE_FORMAT",
    "HEIC photos aren't supported yet. Please upload JPEG, PNG or WebP — on iPhone, choose 'Most Compatible' in Camera settings or upload a screenshot.",
    { supportedTypes: SUPPORTED_TYPES }
  );

const unsupported = (message) =>
  new SplitError(422, "UNSUPPORTED_FILE_TYPE", message, { supportedTypes: SUPPORTED_TYPES });

const unreadable = () =>
  new SplitError(
    422,
    "RECEIPT_UNREADABLE",
    `This image couldn't be read safely, so it wasn't saved. Try another photo or a screenshot (${SUPPORTED_TEXT}).`,
    { supportedTypes: SUPPORTED_TYPES }
  );

const tooManyPixels = () =>
  new SplitError(422, "IMAGE_TOO_LARGE", "This image has too many pixels (more than 50 megapixels). Upload a smaller photo or a screenshot.", {
    maxPixels: decoder.MAX_INPUT_PIXELS,
  });

const MAX_OUTPUT_BYTES = 5 * 1024 * 1024;

const normalizeDeclared = (type) => {
  const text = typeof type === "string" ? type.trim().toLowerCase() : "";
  return text === "image/jpg" || text === "image/pjpeg" ? "image/jpeg" : text;
};

const classifyFailure = (error) => {
  if (error instanceof SplitError) return error; // e.g. 503 TRY_AGAIN from the decode queue
  // the decoder's own pixel limit; the structural pre-filter's size caps stay RECEIPT_UNREADABLE (unchanged)
  if (error && error.receiptTooLarge) return tooManyPixels();
  if (!error || !error.receiptUnreadable) console.error("[split] receipt pipeline error:", error && error.message);
  return unreadable();
};

/**
 * Steps 1–2: type checks and the structural sanitizer (synchronous, no
 * decoding). Exported for the structural tests; uploads use sanitizeReceipt.
 */
const prefilter = (buffer, declaredType) => {
  const declared = normalizeDeclared(declaredType);
  const detected = detectType(buffer);

  if (declared === "image/heic" || declared === "image/heif" || detected === "image/heic") throw heicError();
  if (declared === "application/pdf" || detected === "application/pdf") {
    throw unsupported(`PDF receipts aren't supported yet. Upload a photo or screenshot (${SUPPORTED_TEXT}).`);
  }
  if (!SUPPORTED_TYPES.includes(declared) || !detected || !SUPPORTED_TYPES.includes(detected)) {
    throw unsupported(`Only ${SUPPORTED_TEXT} images are supported.`);
  }
  if (declared !== detected) throw unsupported(`This file isn't a valid ${SUPPORTED_TEXT} image.`);

  const sanitizer = SANITIZERS[detected];
  try {
    const structural = sanitizer.sanitize(buffer);
    sanitizer.verify(structural);
    return { buffer: structural, contentType: detected, sanitizer: { name: sanitizer.name, version: sanitizer.version } };
  } catch (error) {
    throw classifyFailure(error);
  }
};

/** The full pipeline (steps 1–4). Only its output is ever stored. */
const sanitizeReceipt = async (buffer, declaredType) => {
  const pre = prefilter(buffer, declaredType);
  let output;
  try {
    output = await decoder.reencode(pre.buffer, pre.contentType);
    SANITIZERS[output.contentType].verify(output.buffer); // our own output must pass too
  } catch (error) {
    throw classifyFailure(error);
  }
  if (output.buffer.length > MAX_OUTPUT_BYTES) {
    throw new SplitError(413, "RECEIPT_TOO_LARGE", "This image is larger than 5 MB after processing. Upload a smaller photo.");
  }
  return {
    buffer: output.buffer,
    contentType: output.contentType,
    width: output.width,
    height: output.height,
    sanitizer: {
      name: decoder.name,
      version: decoder.version,
      libvips: decoder.libvips,
      prefilter: pre.sanitizer,
      verifiedAt: new Date(),
    },
  };
};

module.exports = { sanitizeReceipt, prefilter, SUPPORTED_TYPES };
