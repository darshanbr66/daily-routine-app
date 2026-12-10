/**
 * Starts the Split & Settle background workers from server.js (never from
 * the app, so tests and scripts don't start them). Each worker checks its
 * own flags and prerequisites and stays off when any is missing.
 */
const startAll = async () => {
  const results = {};
  results.reconciliation = await require("./reconciliation.scheduler").start();
  if (!results.reconciliation.started) console.log(`[split] reconciliation worker not started: ${results.reconciliation.reason}`);
  results.outbox = await require("./outbox.worker").start();
  if (!results.outbox.started) console.log(`[split] outbox worker not started: ${results.outbox.reason}`);
  return results;
};

module.exports = { startAll };
