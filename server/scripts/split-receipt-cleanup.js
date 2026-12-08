/**
 * Operator script: delete receipt files that are no longer needed
 * (database design §5, ADR-010):
 *   - `removed` files (detached from their expense in a committed transaction),
 *   - `pending` files older than 24 hours (an upload that never attached).
 * Attached files are never touched.
 *
 * Until the outbox worker exists (Phase 6) this complements the bounded
 * cleanup that runs on every receipt upload.
 *
 * Usage (reads MONGO_URI from .env):
 *   node scripts/split-receipt-cleanup.js            # dry run: counts only
 *   node scripts/split-receipt-cleanup.js --execute  # delete
 */
require("dotenv").config();
const mongoose = require("mongoose");

const storage = require("../src/services/split/receiptStorage");

const main = async () => {
  const execute = process.argv.includes("--execute");
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set.");
  await mongoose.connect(process.env.MONGO_URI);
  try {
    const count = await storage.cleanup({ limit: 0, dryRun: !execute });
    console.log(execute ? `Deleted ${count} receipt file(s).` : `Dry run: ${count} receipt file(s) would be deleted. Re-run with --execute.`);
  } finally {
    await mongoose.disconnect();
  }
};

main().catch((error) => {
  console.error("Receipt cleanup failed:", error.message);
  process.exitCode = 1;
});
