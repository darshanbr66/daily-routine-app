const mongoose = require("mongoose");

/**
 * Runs `work(session)` in one MongoDB transaction, so an administrator's
 * change and its audit record are saved together or not at all. `work` may
 * run more than once (write conflicts), so it must read the current state
 * first and do nothing outside the database.
 */
const DEADLINE_MS = 5000;
const DUPLICATE_KEY = 11000;
const MAX_ATTEMPTS = 3;

let transactionSupport = null;

const unavailable = (message) => Object.assign(new Error(message), { status: 503 });

const supportsTransactions = async () => {
  if (transactionSupport === null) {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    transactionSupport = Boolean(hello.setName || hello.msg === "isdbgrid");
  }
  return transactionSupport;
};

const attempt = async (work) => {
  if (!(await supportsTransactions())) {
    throw unavailable("[admin] MongoDB transactions are not available.");
  }
  const started = Date.now();
  let result;
  await mongoose.connection.transaction(
    async (session) => {
      if (Date.now() - started > DEADLINE_MS) {
        throw unavailable("[admin] Transaction retries exhausted.");
      }
      result = await work(session);
    },
    { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } }
  );
  return result;
};

const runTransaction = async (work) => {
  for (let tries = 1; ; tries += 1) {
    try {
      return await attempt(work);
    } catch (error) {
      // Two first-time writes of the same lock: the second runs again
      if (error.code !== DUPLICATE_KEY || tries >= MAX_ATTEMPTS) throw error;
    }
  }
};

module.exports = { runTransaction };
