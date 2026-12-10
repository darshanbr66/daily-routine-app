/**
 * Test helpers for Step 4.4 (checkpoints and write-path checks).
 *
 *  - seedCorrections: appends `count` balanced, CONSISTENT correction entries
 *    with the raw driver (sequence, cache and a listing recovery action all
 *    agree), so a group reaches the 500-entry checkpoint interval quickly
 *    and still reconciles clean (R09 needs the recovery action).
 *  - insertCheckpoint: stores a valid checkpoint for a clean run regardless
 *    of the interval (models validate everything), in one transaction.
 */
const mongoose = require("mongoose");

const checkpointRules = require("../../../src/services/split/checkpoint");

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const col = (name) => mongoose.connection.collection(name);

const seedCorrections = async (groupId, memberIds, count) => {
  const group = await col("split_groups").findOne({ _id: oid(groupId) });
  const actionId = new mongoose.Types.ObjectId();
  const docs = [];
  const delta = new Map();
  for (let i = 0; i < count; i += 1) {
    const from = memberIds[i % memberIds.length];
    const to = memberIds[(i + 1) % memberIds.length];
    const amount = 1 + (i % 97);
    docs.push({
      _id: new mongoose.Types.ObjectId(),
      group: oid(groupId),
      sequence: group.ledgerSeq + 1 + i,
      kind: "correction",
      source: { type: "recovery", id: actionId, version: 1 + i }, // unique per entry (source index)
      reverses: null,
      postings: [
        { member: oid(to), deltaMinor: amount },
        { member: oid(from), deltaMinor: -amount },
      ],
      edges: [{ from: oid(from), to: oid(to), amountMinor: amount }],
      currency: group.currency,
      actorUser: null,
      createdAt: new Date(),
    });
    delta.set(to, (delta.get(to) || 0) + amount);
    delta.set(from, (delta.get(from) || 0) - amount);
  }
  await col("split_ledger_entries").insertMany(docs);
  await col("split_recovery_actions").insertOne({ _id: actionId, group: oid(groupId), ledgerEntryIds: docs.map((d) => d._id), createdAt: new Date() });
  await col("split_groups").updateOne({ _id: oid(groupId) }, { $set: { ledgerSeq: group.ledgerSeq + count } });
  for (const [member, value] of delta) {
    if (value !== 0) await col("split_groups").updateOne({ _id: oid(groupId), "members._id": oid(member) }, { $inc: { "members.$.balanceMinor": value } });
  }
  return { actionId, first: group.ledgerSeq + 1, last: group.ledgerSeq + count };
};

/** Stores a valid checkpoint (and its `checkpoint` report) for a clean run, ignoring the interval. */
const insertCheckpoint = async (run) => {
  const SplitReconciliationReport = mongoose.model("SplitReconciliationReport");
  const SplitLedgerCheckpoint = mongoose.model("SplitLedgerCheckpoint");
  const { result } = run;
  if (run.status !== "clean") throw new Error("insertCheckpoint: needs a clean run");
  let out;
  await mongoose.connection.transaction(async (session) => {
    const [report] = await SplitReconciliationReport.create(
      [{ group: oid(run.groupId), purpose: "checkpoint", sequence: result.sequence, writeSeq: result.writeSeq, reportHash: result.reportHash, report: result.reportText }],
      { session }
    );
    const body = { group: oid(run.groupId), sequence: result.sequence, entryCount: result.sequence, balances: checkpointRules.rowsFromVector(result.report.vectors.L) };
    const [checkpoint] = await SplitLedgerCheckpoint.create([{ ...body, balancesHash: checkpointRules.balancesHashOf(body), reportId: report._id, reportHash: result.reportHash }], { session });
    out = { report: report.toObject(), checkpoint: checkpoint.toObject() };
  });
  return out;
};

module.exports = { seedCorrections, insertCheckpoint };
