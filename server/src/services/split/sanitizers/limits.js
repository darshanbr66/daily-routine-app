/**
 * Size limits shared by the receipt sanitizers (security §6.2). Receipts
 * are photos or screenshots; anything larger is refused rather than
 * passed on to viewers (decompression bombs).
 */
const MAX_DIMENSION = 16384;
const MAX_PIXELS = 50_000_000;

module.exports = { MAX_DIMENSION, MAX_PIXELS };
