/**
 * Sends the savings reminders that are due, then exits. Meant for cron,
 * every 5 minutes (setup: docs/modules/savings-reminders.md). Safe to run
 * late, twice or on two machines at once: no reminder is sent twice.
 *
 *   node scripts/savings-reminders.js            # send
 *   node scripts/savings-reminders.js --dry-run  # count only
 *
 * Reads server/.env. Prints counts only, no names or addresses.
 */
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });

// Same resolvers as server.js, for the Atlas address
require("node:dns").setServers(["8.8.8.8", "1.1.1.1"]);

const mongoose = require("mongoose");

const { runReminders } = require("../src/services/savings/reminderJob");

const main = async () => {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set.");
  const dryRun = process.argv.includes("--dry-run");
  await mongoose.connect(process.env.MONGO_URI, {
    autoIndex: !dryRun,
    autoCreate: !dryRun,
  });
  try {
    const result = await runReminders({ dryRun });
    console.log(`[savings] reminders${dryRun ? " (dry run)" : ""} ${JSON.stringify(result)}`);
    if (result.errors > 0) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
};

main().catch((error) => {
  console.error("[savings] Reminder run failed:", error.message);
  process.exitCode = 1;
});
