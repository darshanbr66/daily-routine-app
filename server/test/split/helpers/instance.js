/**
 * One application instance for the two-process tests (testing strategy
 * §2.10): a separate Node process with its own Mongoose connection to the
 * shared replica set, serving the real app on a random local port.
 *
 * Started with child_process.fork(file, [mongoUri]); reports
 * { ready: port } over IPC and exits on "stop".
 */
require("../../helpers/isolation");
const { assertLocalDatabase } = require("../../helpers/isolation");

const uri = process.argv[2];
assertLocalDatabase(uri);

process.env.SPLIT_SETTLE_ENABLED = "true";
process.env.SPLIT_RECEIPT_UPLOADS_ENABLED = "true";
for (const name of ["SPLIT_GROUP_WRITE_LIMIT", "SPLIT_INVITE_LIMIT", "SPLIT_FINANCIAL_WRITE_LIMIT", "SPLIT_PREVIEW_LIMIT", "SPLIT_RECEIPT_LIMIT"]) {
  process.env[name] = "100000";
}

require("../../../src/config/mail").sendEmail = async () => ({});
const mongoose = require("mongoose");

const main = async () => {
  await mongoose.connect(uri);
  const app = require("../../../src/app.js");
  const server = app.listen(0, "127.0.0.1", () => process.send({ ready: server.address().port, pid: process.pid }));
  process.on("message", async (message) => {
    if (message === "stop") {
      server.close();
      await mongoose.disconnect();
      process.exit(0);
    }
  });
};

main().catch((error) => {
  console.error("[instance] failed to start:", error);
  process.exit(1);
});
