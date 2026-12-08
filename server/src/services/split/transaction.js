const mongoose = require("mongoose");

const { SplitError } = require("../../utils/split/SplitError");
const idempotency = require("./idempotency.service");

/**
 * runFinanceTransaction (backend architecture §5, ADR-004).
 *
 * Every Split & Settle write runs in one MongoDB transaction: the change,
 * its activity record and (when given) the idempotency record commit
 * together or not at all. There is NO non-transactional fallback: without
 * a replica set the write is refused with 503 TRANSACTIONS_UNAVAILABLE.
 *
 * Transient errors (write conflicts between concurrent requests, on any
 * number of server instances) are retried by the driver; after ~5 s the
 * request fails with 503 TRY_AGAIN and the client retries with the same
 * Idempotency-Key.
 */
const DEADLINE_MS = 5000;

let transactionSupport = null;

/**
 * Module-local copy of the replica-set detection used by Notes
 * (noteHistory.service.js is not imported or changed). NOTE_TRANSACTIONS
 * has no effect here.
 */
const supportsTransactions = async () => {
  if (transactionSupport !== null) return transactionSupport;
  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    transactionSupport = Boolean(hello.setName || hello.msg === "isdbgrid");
  } catch (error) {
    console.error("[split] transaction support check failed:", error.message);
    return false; // not cached: try again next time
  }
  return transactionSupport;
};

const transactionsUnavailable = () =>
  new SplitError(
    503,
    "TRANSACTIONS_UNAVAILABLE",
    "Split & Settle needs a MongoDB replica set. Changes are refused rather than saved without a transaction."
  );

/**
 * @param {{ idempotency?: { userId, key, fingerprint, resourceType } }} options
 * @param {(session) => Promise<{ ref?: { id, v?, s? }, ... }>} work
 * @returns the value returned by `work`, or `{ replayed: true, record }`
 *          when the idempotency key was already used for the same request.
 */
const runFinanceTransaction = async (options, work) => {
  if (!(await supportsTransactions())) throw transactionsUnavailable();

  const started = Date.now();
  const key = options.idempotency || null;
  let result;

  try {
    await mongoose.connection.transaction(
      async (session) => {
        if (Date.now() - started > DEADLINE_MS) {
          console.error("[split] TXN_RETRIES_EXHAUSTED");
          throw new SplitError(503, "TRY_AGAIN", "The group is busy. Please try again.");
        }
        if (key) await idempotency.insert(key, session);
        result = await work(session);
        if (key && result && result.ref) await idempotency.setResult(key, result.ref, session);
      },
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } }
    );
  } catch (error) {
    if (key && idempotency.isDuplicateKeyError(error)) {
      const record = await idempotency.find(key);
      if (record) return { replayed: true, record: idempotency.assertSameRequest(record, key) };
    }
    throw error;
  }
  return result;
};

/** Throws 503 TRANSACTIONS_UNAVAILABLE before any side effect (e.g. storing a receipt file). */
const requireTransactions = async () => {
  if (!(await supportsTransactions())) throw transactionsUnavailable();
};

module.exports = { runFinanceTransaction, supportsTransactions, requireTransactions };
