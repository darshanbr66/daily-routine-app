/**
 * Split & Settle — write-path integrity check benchmark (phase-4 plan §5;
 * Step 4.4). `npm run bench:split-ledger` — NOT part of `npm test`.
 *
 *   node scripts/bench-split-ledger.js [--sizes 100,1000,10000,100000] [--reps 30] [--json]
 *
 * Safety: always runs against a throwaway local single-node replica set
 * started by mongodb-memory-server (a real mongod with WiredTiger). It never
 * reads .env and refuses any non-local database (test/helpers/isolation).
 *
 * For each size N it builds ONE group of 10 members with N consistent ledger
 * entries (3 postings each; cache = ledger; a listing recovery action so the
 * group reconciles clean), and — like production after ≥ 500 entries — a
 * REAL report-linked checkpoint created from a clean full reconciliation at
 * sequence N − 499 (worst case: 499 entries after it, the most the 500-entry
 * interval allows before the next checkpoint is due). N < 500 → no
 * checkpoint (check C then sums from sequence 1, as in production).
 *
 * Every measurement runs the real ledger.service functions inside a real
 * snapshot transaction, after a gate-like `$inc` of ledgerSeq (as
 * runFinanceTransaction + the group gate do), and the transaction is then
 * ABORTED, so the ledger stays at N entries for every repetition:
 *   A  count            countCheck (index-only countDocuments over 1..first−1)
 *   B  beyond           beyondCheck
 *   C  member (cp)      memberCheck — latest checkpoint + its report verified
 *                       + Σ postings of the 3 touched members after it
 *   ref full members    Σ postings of the 3 touched members from sequence 1
 *                       (what C costs without a checkpoint)
 *   ref full group      Σ postings of all 10 members from sequence 1
 *   A+B+C combined      verifyBeforeAppend (exactly what append runs)
 *   append total        ledger.append of one 3-posting entry (checks +
 *                       insert + cache $inc + zero-sum check), aborted
 * Keys/documents examined come from explain("executionStats"), outside the
 * transaction (explain isn't allowed inside one).
 */
const { assertLocalDatabase } = require("../test/helpers/isolation"); // test env, never .env

const os = require("node:os");
const { performance } = require("node:perf_hooks");
const mongoose = require("mongoose");

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SIZES = arg("sizes", "100,1000,10000,100000")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isSafeInteger(n) && n >= 1);
const REPS = Math.max(5, Number(arg("reps", "30")) || 30);
const WARMUP = 3;
const JSON_OUT = args.includes("--json");
const MEMBERS = 10;
const TOUCHED = 3;
const INTERVAL_GAP = 499;

const oid = () => new mongoose.Types.ObjectId();
const col = (name) => mongoose.connection.collection(name);

const stats = (samples) => {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
  const mean = sorted.reduce((s, v) => s + v, 0) / sorted.length;
  return { median: at(0.5), p95: at(0.95), min: sorted[0], max: sorted[sorted.length - 1], mean };
};
const ms = (v) => (v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : v.toFixed(0));

/** Deep search for the first executionStats-like object with key/doc counts. */
const examined = (explain) => {
  let keys = 0;
  let docs = 0;
  let found = false;
  const walk = (node) => {
    if (!node || typeof node !== "object" || found) return;
    if (node.executionStats && typeof node.executionStats.totalKeysExamined === "number") {
      keys = node.executionStats.totalKeysExamined;
      docs = node.executionStats.totalDocsExamined;
      found = true;
      return;
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(explain);
  return found ? { keys, docs } : null;
};

/** Seeds `count` consistent correction entries starting at `from` (raw driver, batched). */
const seedEntries = async (group, members, from, count, actionId, ids, cache) => {
  const BATCH = 5000;
  for (let start = 0; start < count; start += BATCH) {
    const docs = [];
    for (let i = start; i < Math.min(count, start + BATCH); i += 1) {
      const seq = from + i;
      // 3 postings: two members pay into one (Σ = 0); rotates over all members
      const to = members[seq % MEMBERS];
      const f1 = members[(seq + 3) % MEMBERS];
      const f2 = members[(seq + 7) % MEMBERS];
      const a1 = 100 + (seq % 97);
      const a2 = 50 + (seq % 89);
      const _id = oid();
      ids.push(_id);
      docs.push({
        _id,
        group: group._id,
        sequence: seq,
        kind: "correction",
        source: { type: "recovery", id: actionId, version: seq },
        reverses: null,
        postings: [
          { member: to, deltaMinor: a1 + a2 },
          { member: f1, deltaMinor: -a1 },
          { member: f2, deltaMinor: -a2 },
        ],
        edges: [
          { from: f1, to, amountMinor: a1 },
          { from: f2, to, amountMinor: a2 },
        ],
        currency: "INR",
        actorUser: null,
        createdAt: new Date(),
      });
      cache.set(String(to), (cache.get(String(to)) || 0) + a1 + a2);
      cache.set(String(f1), (cache.get(String(f1)) || 0) - a1);
      cache.set(String(f2), (cache.get(String(f2)) || 0) - a2);
    }
    await col("split_ledger_entries").insertMany(docs, { ordered: false });
  }
};

const setState = async (group, members, ledgerSeq, cache, actionId, ids) => {
  const $set = { ledgerSeq };
  members.forEach((m, i) => {
    $set[`members.${i}.balanceMinor`] = cache.get(String(m)) || 0;
  });
  await col("split_groups").updateOne({ _id: group._id }, { $set });
  await col("split_recovery_actions").updateOne({ _id: actionId }, { $set: { group: group._id, ledgerEntryIds: ids, createdAt: new Date() } }, { upsert: true });
};

const buildGroup = async (n, models, services) => {
  const { SplitGroup, SplitReconciliationReport, SplitLedgerCheckpoint } = models;
  const { reconciliation, checkpointRules } = services;
  const now = new Date();
  const group = await SplitGroup.create({
    name: `Bench ${n}`,
    type: "other",
    currency: "INR",
    createdBy: oid(),
    members: Array.from({ length: MEMBERS }, (_, i) => ({ user: null, displayName: `Member ${i + 1}`, role: i === 0 ? "owner" : "member", status: "active", joinedAt: now })),
  });
  const members = group.members.map((m) => m._id);
  const actionId = oid();
  const ids = [];
  const cache = new Map();
  const cpAt = n >= 500 ? n - INTERVAL_GAP : 0;
  let checkpoint = null;
  const t0 = performance.now();
  if (cpAt > 0) {
    await seedEntries(group, members, 1, cpAt, actionId, ids, cache);
    await setState(group, members, cpAt, cache, actionId, ids);
    const run = await reconciliation.reconcileGroup(group._id, { maxDurationMs: 280000 });
    if (run.status !== "clean") throw new Error(`bench: reconciliation at ${cpAt} was ${run.status} ${JSON.stringify(run.result ? run.result.findings.slice(0, 3) : run.reason)}`);
    const { result } = run;
    await mongoose.connection.transaction(async (session) => {
      const [report] = await SplitReconciliationReport.create(
        [{ group: group._id, purpose: "checkpoint", sequence: result.sequence, writeSeq: result.writeSeq, reportHash: result.reportHash, report: result.reportText }],
        { session }
      );
      const body = { group: group._id, sequence: result.sequence, entryCount: result.sequence, balances: checkpointRules.rowsFromVector(result.report.vectors.L) };
      [checkpoint] = await SplitLedgerCheckpoint.create([{ ...body, balancesHash: checkpointRules.balancesHashOf(body), reportId: report._id, reportHash: result.reportHash }], { session });
    });
  }
  await seedEntries(group, members, cpAt + 1, n - cpAt, actionId, ids, cache);
  await setState(group, members, n, cache, actionId, ids);
  const final = await reconciliation.reconcileGroup(group._id, { maxDurationMs: 280000 });
  if (final.status !== "clean") throw new Error(`bench: group of ${n} doesn't reconcile clean (${final.status})`);
  return { groupId: group._id, members, checkpointSeq: checkpoint ? checkpoint.sequence : null, setupMs: performance.now() - t0 };
};

const main = async () => {
  delete process.env.MONGO_URI;
  const { MongoMemoryReplSet } = require("mongodb-memory-server");
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  const uri = replSet.getUri();
  assertLocalDatabase(uri);
  await mongoose.connect(uri);

  const models = {};
  for (const name of ["SplitGroup", "SplitLedgerEntry", "SplitExpense", "SplitReconciliationReport", "SplitLedgerCheckpoint"]) {
    models[name] = require(`../src/models/split/${name}.js`);
    await models[name].init();
  }
  const services = {
    ledger: require("../src/services/split/ledger.service.js"),
    reconciliation: require("../src/services/split/reconciliation.service.js"),
    checkpointRules: require("../src/services/split/checkpoint.js"),
  };
  const { ledger } = services;
  const { SplitGroup, SplitLedgerEntry } = models;

  const build = await mongoose.connection.db.admin().command({ buildInfo: 1 });
  const status = await mongoose.connection.db.admin().command({ serverStatus: 1 });
  const env = {
    cpu: `${os.cpus()[0].model} × ${os.cpus().length}`,
    memoryGiB: Math.round(os.totalmem() / 2 ** 30),
    os: `${os.type()} ${os.release()} (${os.arch()})`,
    node: process.version,
    mongodb: build.version,
    storageEngine: status.storageEngine && status.storageEngine.name,
    topology: "single-node replica set (mongodb-memory-server, local mongod)",
    mongoose: mongoose.version,
    reps: REPS,
    warmup: WARMUP,
    members: MEMBERS,
    touchedMembers: TOUCHED,
    postingsPerEntry: 3,
  };
  if (!JSON_OUT) {
    console.log("Split & Settle — write-path integrity check benchmark");
    for (const [k, v] of Object.entries(env)) console.log(`  ${k}: ${v}`);
  }

  const results = [];
  for (const n of SIZES) {
    const built = await buildGroup(n, models, services);
    const { groupId, members } = built;
    const touched = members.slice(0, TOUCHED).map(String);
    const all = members.map(String);
    const first = n + 1;
    const samples = { count: [], beyond: [], member: [], fullMembers: [], fullGroup: [], combined: [], append: [] };

    for (let rep = 0; rep < WARMUP + REPS; rep += 1) {
      const session = await mongoose.startSession();
      try {
        session.startTransaction({ readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
        // the gate: reserve one sequence number (write lock on the group)
        const group = await SplitGroup.findOneAndUpdate({ _id: groupId }, { $inc: { ledgerSeq: 1, writeSeq: 1 } }, { session, returnDocument: "after" }).lean();
        const time = async (key, fn) => {
          const t = performance.now();
          const value = await fn();
          if (rep >= WARMUP) samples[key].push(performance.now() - t);
          return value;
        };
        const okCount = await time("count", () => ledger.countCheck(session, groupId, first));
        const okBeyond = await time("beyond", () => ledger.beyondCheck(session, groupId, first));
        const member = await time("member", () => ledger.memberCheck(session, group, first, touched));
        await time("fullMembers", () => ledger.memberSums(session, groupId, 0, first, touched));
        await time("fullGroup", () => ledger.memberSums(session, groupId, 0, first, all));
        await time("combined", () => ledger.verifyBeforeAppend(session, group, first, touched));
        if (!okCount || !okBeyond || !member.ok) throw new Error(`bench: integrity checks failed on a consistent ledger (n=${n})`);
        const entry = {
          kind: "correction",
          source: { type: "recovery", id: oid(), version: 1 },
          reverses: null,
          postings: [
            { memberId: touched[0], deltaMinor: 300 },
            { memberId: touched[1], deltaMinor: -100 },
            { memberId: touched[2], deltaMinor: -200 },
          ],
          edges: [
            { from: touched[1], to: touched[0], amountMinor: 100 },
            { from: touched[2], to: touched[0], amountMinor: 200 },
          ],
        };
        await time("append", () => ledger.append(session, group, [entry], null));
      } finally {
        if (session.inTransaction()) await session.abortTransaction(); // the ledger stays at n entries
        await session.endSession();
      }
    }

    // keys / docs examined (outside a transaction)
    const db = mongoose.connection.db;
    const gid = groupId;
    const cpSeq = built.checkpointSeq || 0;
    // exactly the production check-C pipeline
    const sumPipeline = (after, ids) => ledger.memberSumPipeline(gid, after, first, ids);
    const explainAgg = (pipeline) => SplitLedgerEntry.aggregate(pipeline).explain("executionStats");
    const scans = {
      count: examined(await db.command({ explain: { count: "split_ledger_entries", query: { group: gid, sequence: { $lt: first } } }, verbosity: "executionStats" })),
      beyond: examined(await SplitLedgerEntry.find({ group: gid, sequence: { $gte: first } }, { _id: 1 }).limit(1).explain("executionStats")),
      member: examined(await explainAgg(sumPipeline(cpSeq, touched))),
      fullMembers: examined(await explainAgg(sumPipeline(0, touched))),
      fullGroup: examined(await explainAgg(sumPipeline(0, all))),
    };

    const row = { entries: n, checkpointSeq: built.checkpointSeq, entriesAfterCheckpoint: n - (built.checkpointSeq || 0), setupMs: Math.round(built.setupMs), timings: {}, scans };
    for (const [key, list] of Object.entries(samples)) row.timings[key] = stats(list);
    results.push(row);
    if (!JSON_OUT) {
      console.log(`\n== ${n.toLocaleString("en-US")} entries — checkpoint at ${built.checkpointSeq ?? "none"} (${row.entriesAfterCheckpoint} after it); setup ${Math.round(built.setupMs)} ms; ${REPS} reps`);
      const label = { count: "A count", beyond: "B beyond", member: "C member (checkpoint-relative)", fullMembers: "ref: full sum, 3 touched members", fullGroup: "ref: full group sum, 10 members", combined: "A+B+C combined", append: "append total (aborted)" };
      for (const key of Object.keys(samples)) {
        const t = row.timings[key];
        const scan = scans[key] ? `  keys ${scans[key].keys} / docs ${scans[key].docs}` : "";
        console.log(`  ${label[key].padEnd(36)} median ${ms(t.median).padStart(7)} ms   p95 ${ms(t.p95).padStart(7)} ms${scan}`);
      }
    }
    await col("split_ledger_entries").deleteMany({ group: groupId }); // keep the next size's indexes small
  }

  if (JSON_OUT) console.log(JSON.stringify({ env, results }, null, 2));
  await mongoose.disconnect();
  await replSet.stop();
};

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
