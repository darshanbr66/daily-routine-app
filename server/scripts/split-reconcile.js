/**
 * Operator script: READ-ONLY reconciliation (phase-4 plan §4.3, Step 4.3).
 *
 *   node scripts/split-reconcile.js --probe [--json]
 *       Checks that snapshot reads work on this deployment (R2): opens a
 *       snapshot session and reads one document id from two collections.
 *       Exit 0 if available, 3 if not — the reconciliation worker
 *       (Step 4.5) must stay disabled while this fails. Passing in tests
 *       does NOT establish production compatibility: run it against the
 *       actual deployment.
 *
 *   node scripts/split-reconcile.js --group <groupId> [--json]
 *       Reconciles one group in a snapshot and prints the result: status,
 *       failing checks, lock reason that WOULD apply and the report hash.
 *       --json: exactly one JSON document on stdout,
 *       { status, reason?, reportHash?, report? } (report = the canonical
 *       body). Logs go to stderr. Exit 0 clean or skipped, 1 failed,
 *       3 unavailable (fail closed), 2 usage error.
 *
 * This script never writes: it records no result, locks nothing and
 * stores no report. Recording happens only through the fenced worker
 * (Step 4.5) or the recovery tooling (Step 4.6). Reads MONGO_URI from .env.
 * Output contains member ids and amounts only — no names or emails.
 */
require("dotenv").config({ quiet: true }); // keep stdout clean for --json
const mongoose = require("mongoose");

const reconciliation = require("../src/services/split/reconciliation.service");

const usage = () => {
  console.error("Usage: node scripts/split-reconcile.js --probe | --group <groupId> [--json]");
  process.exitCode = 2;
};

const main = async () => {
  const args = process.argv.slice(2);
  const probe = args.includes("--probe");
  const groupIndex = args.indexOf("--group");
  const groupId = groupIndex >= 0 ? args[groupIndex + 1] : null;
  if (probe === Boolean(groupId) || (groupIndex >= 0 && !/^[a-f0-9]{24}$/.test(groupId || ""))) return usage();
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set.");
  await mongoose.connect(process.env.MONGO_URI);
  try {
    if (probe) {
      const result = await reconciliation.probeSnapshot();
      if (args.includes("--json")) console.log(JSON.stringify({ snapshot: result.ok ? "available" : "unavailable", ...(result.ok ? {} : { reason: result.reason }) }));
      else console.log(result.ok ? "Snapshot reads: available." : `Snapshot reads: UNAVAILABLE (${result.reason}). Keep the reconciliation worker disabled.`);
      process.exitCode = result.ok ? 0 : 3;
      return undefined;
    }
    const run = await reconciliation.reconcileGroup(groupId);
    if (args.includes("--json")) {
      const out = { status: run.status };
      if (run.reason) out.reason = run.reason;
      if (run.result) Object.assign(out, { reportHash: run.result.reportHash, report: run.result.report });
      console.log(JSON.stringify(out));
    } else {
      console.log(`group=${groupId} status=${run.status}${run.reason ? ` reason=${run.reason}` : ""}`);
      if (run.result) {
        const failing = [...new Set(run.result.findings.filter((f) => f.severity !== "warning").map((f) => f.code))];
        const warnings = [...new Set(run.result.findings.filter((f) => f.severity === "warning").map((f) => f.code))];
        console.log(`as_of_sequence=${run.result.sequence} entries=${run.result.report.entryCount} hash=${run.result.reportHash}`);
        console.log(`failing=${failing.join(",") || "-"} warnings=${warnings.join(",") || "-"} would_lock=${run.result.lockReason || "no"}`);
        console.log("Read-only: nothing was recorded or locked.");
      }
    }
    process.exitCode = { clean: 0, failed: 1, skipped: 0, unavailable: 3 }[run.status];
    return undefined;
  } finally {
    await mongoose.disconnect();
  }
};

main().catch((error) => {
  console.error("Reconciliation failed:", error.message);
  process.exitCode = 3;
});
