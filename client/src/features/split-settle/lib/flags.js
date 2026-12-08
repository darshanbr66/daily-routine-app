/**
 * Split & Settle feature flag (development roadmap §0).
 * VITE_SPLIT_SETTLE_ENABLED=true shows the navigation item and routes;
 * the server must also run with SPLIT_SETTLE_ENABLED=true.
 */
/** Receipt uploads (off by default; the server has its own switch, SPLIT_RECEIPT_UPLOADS_ENABLED). */
export const areReceiptUploadsEnabled = () =>
  typeof import.meta !== "undefined" &&
  Boolean(import.meta.env) &&
  import.meta.env.VITE_SPLIT_RECEIPT_UPLOADS_ENABLED === "true";

export const isSplitSettleEnabled = () =>
  typeof import.meta !== "undefined" &&
  Boolean(import.meta.env) &&
  import.meta.env.VITE_SPLIT_SETTLE_ENABLED === "true";
