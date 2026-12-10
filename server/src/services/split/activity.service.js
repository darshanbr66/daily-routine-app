const SplitActivity = require("../../models/split/SplitActivity");

/**
 * Writes immutable activity records inside the caller's transaction
 * (financial rules SL-10, roadmap "audit from day one"). A failure aborts
 * the whole operation, so no change is ever stored without its record.
 *
 * Records hold ids and field names only, never names or emails (ADR-017).
 */
let failNextInsert = false;

/** Test hook (NODE_ENV=test only): the next insert throws, to prove atomicity. */
const failNextActivityInsertForTest = () => {
  if (process.env.NODE_ENV !== "test") throw new Error("Test hook is only available in tests.");
  failNextInsert = true;
};

const record = async (session, entries) => {
  const list = (Array.isArray(entries) ? entries : [entries]).filter(Boolean);
  if (list.length === 0) return;
  if (failNextInsert) {
    failNextInsert = false;
    throw new Error("Injected activity failure (test hook).");
  }
  const docs = list.map((entry) => ({
    group: entry.group,
    actorUser: entry.actorUser || null,
    actorMember: entry.actorMember || null,
    action: entry.action,
    target: entry.target || { type: null, id: null, version: null },
    summary: entry.summary || {},
    involvedMembers: entry.involvedMembers || [],
    sequenceAfter: entry.sequenceAfter ?? null,
  }));
  const created = await SplitActivity.create(docs, { session, ordered: true });
  // Phase 6.1: notifications go through the outbox, in the same transaction
  await require("./outbox.service").enqueueForActivities(session, created);
};

module.exports = { record, failNextActivityInsertForTest };
