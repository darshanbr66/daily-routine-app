const mongoose = require("mongoose");

/**
 * Runs `work(session)` in one MongoDB transaction, so an entry and its
 * audit record are saved together or not at all. There is no
 * non-transactional fallback: without a replica set (Atlas always is
 * one) the write is refused with a 503.
 *
 * Write conflicts are retried by the driver for up to ~5 s. When two
 * requests create the same record at once, the unique index lets one in
 * and the other runs again from what is now stored; `work` must
 * therefore read the current state first.
 */
const DEADLINE_MS = 5000;
const DUPLICATE_KEY = 11000;
const MAX_ATTEMPTS = 3;

let transactionSupport = null;

const unavailable = (message) => {
  const error = new Error(message);
  error.status = 503;
  return error;
};

const supportsTransactions = async () => {
  if (transactionSupport !== null) return transactionSupport;
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  transactionSupport = Boolean(hello.setName || hello.msg === "isdbgrid");
  return transactionSupport;
};

const attemptTransaction = async (work) => {
  if (!(await supportsTransactions())) {
    throw unavailable("[savings] MongoDB transactions are not available.");
  }

  const started = Date.now();
  let result;
  await mongoose.connection.transaction(
    async (session) => {
      if (Date.now() - started > DEADLINE_MS) {
        throw unavailable("[savings] Transaction retries exhausted.");
      }
      result = await work(session);
    },
    { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } }
  );
  return result;
};

const runTransaction = async (work) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await attemptTransaction(work);
    } catch (error) {
      if (error.code !== DUPLICATE_KEY || attempt >= MAX_ATTEMPTS) throw error;
    }
  }
};

module.exports = { runTransaction };
