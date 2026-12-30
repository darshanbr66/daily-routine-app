/**
 * Sends the announcements that are due, then exits. Meant for cron, every
 * 5 minutes (setup: docs/modules/announcements.md). Safe to run late, twice
 * or on two machines at once: nobody gets an announcement twice.
 *
 *   node scripts/announcements.js            # send
 *   node scripts/announcements.js --dry-run  # count only
 *
 * Reads server/.env. Does nothing until announcements are enabled there.
 * Prints counts only, no names or addresses.
 */
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });

// Same resolvers as server.js, for the Atlas address
require("node:dns").setServers(["8.8.8.8", "1.1.1.1"]);

const mongoose = require("mongoose");

const { runAnnouncements } = require("../src/services/announcements/deliveryJob");

const main = async () => {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set.");
  const dryRun = process.argv.includes("--dry-run");
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: !dryRun, autoCreate: !dryRun });
  try {
    const result = await runAnnouncements({ dryRun });
    console.log(`[announcements]${dryRun ? " dry run" : ""} ${JSON.stringify(result)}`);
  } finally {
    await mongoose.disconnect();
  }
};

main().catch((error) => {
  console.error("[announcements] Run failed:", error.message);
  process.exitCode = 1;
});
