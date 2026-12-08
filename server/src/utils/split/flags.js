/**
 * Feature flag (development roadmap §0): SPLIT_SETTLE_ENABLED=true turns
 * the /api/v1/split routes on. Read per request so it can be switched in
 * tests without reloading the app; anything other than "true" is off.
 */
const isSplitEnabled = () => process.env.SPLIT_SETTLE_ENABLED === "true";

/**
 * Receipt UPLOADS (Phase 3 review): off unless SPLIT_RECEIPT_UPLOADS_ENABLED=true.
 * The server validates receipt structure but does not decode pixel data
 * yet, so uploads stay disabled in production until a decoder is approved
 * (security §6.5). Viewing and removing existing receipts are not affected.
 */
const areReceiptUploadsEnabled = () => process.env.SPLIT_RECEIPT_UPLOADS_ENABLED === "true";

module.exports = { isSplitEnabled, areReceiptUploadsEnabled };
