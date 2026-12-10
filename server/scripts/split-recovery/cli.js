#!/usr/bin/env node
/**
 * Split & Settle recovery CLI (phase-4 plan §8; financial rules §11.8;
 * ADR-019, ADR-023). Operator tooling — there is NO HTTP route for any of
 * this, and the application `admin` role has no part in it.
 *
 *   keygen        --out <key.pem>                                   (offline)
 *   registry-sign --payload <registry.json> --key <custodian.pem> --out <file>   (offline, custodian)
 *   lock          --group <id> --operator op:<id>
 *   plan          --group <id> --incident INC-… --operator op:<id> --reason "…" --ops <ops.json>
 *                 [--registry-version N] [--commit <git sha>] --out <packet.json>
 *   submit        --packet <packet.json> --key <operator.pem> --out <submission.json>  (offline, operator)
 *   review        --packet <packet.json> --submission <file> --registry <file>
 *                 --reviewer rev:<id> --key <reviewer.pem> [--approve --hours 72 --comments "…" --out <approval.json>]
 *   execute       --packet <file> --confirm-db <name> --operator op:<id>
 *                 [--submission <file> --approval <file> --registry <file>]   (production: all three)
 *   verify        --incident INC-…
 *
 * Production (SPLIT_ENV=production or a non-local database): with the
 * empty trust anchor (trust.js) only `lock` works — plus the read-only
 * scripts/split-reconcile.js (reconcile, --probe). Reads MONGO_URI from
 * .env for the commands that need the database.
 */
require("dotenv").config({ quiet: true });
const fs = require("node:fs");
const mongoose = require("mongoose");

const { canonicalize } = require("../../src/services/split/canonical");
const trust = require("./trust");
const cryptoLib = require("./crypto");
const { signRegistry, verifyRegistry, reviewerAt, assertTrust } = require("./registry");
const { signSubmission, verifySubmission, approvalPayload, signApproval } = require("./approval");
const { planRecovery, packetHashOf } = require("./packet");
const { executeRecovery, verifyIncident, lockByOperator, recoveryMode } = require("./steps");

const args = process.argv.slice(2);
const command = args[0];
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const flag = (name) => args.includes(`--${name}`);
const need = (name) => {
  const value = opt(name);
  if (!value) throw cryptoLib.recoveryError("USAGE", `--${name} is required.`);
  return value;
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeCanonical = (file, value) => fs.writeFileSync(file, `${canonicalize(value)}\n`, { flag: "wx" }); // never overwrite

const withDb = async (work) => {
  if (!process.env.MONGO_URI) throw cryptoLib.recoveryError("USAGE", "MONGO_URI is not set.");
  await mongoose.connect(process.env.MONGO_URI);
  try {
    return await work();
  } finally {
    await mongoose.disconnect();
  }
};

/** Production with an empty pin refuses everything but `lock`. */
const productionGate = () => {
  if (recoveryMode() === "production") assertTrust(trust);
};

const summary = (packet) => {
  const lines = [`incident ${packet.incidentId} · group ${packet.groupId} · ${packet.environment} · database ${packet.database}`, `operator ${packet.operatorId} · reason: ${packet.reason}`];
  const failing = [...new Set(packet.currentReport.report.findings.filter((f) => f.severity !== "warning").map((f) => f.code))];
  lines.push(`current reconciliation: ${packet.currentReport.report.result}${failing.length ? ` (${failing.join(", ")})` : ""}`);
  for (const step of packet.steps) {
    lines.push(`step ${step.step}: ${step.action}`);
    if (step.cacheRebuild) lines.push("  rebuild cached balances to the ledger balances");
    for (const e of step.entries || []) lines.push(`  append #${e.sequence} ${e.kind}: ${e.postings.map((p) => `${p.member} ${p.deltaMinor > 0 ? "+" : ""}${p.deltaMinor}`).join(", ")}`);
  }
  lines.push("balances (member: before → after):");
  packet.vectors.before.L.forEach((row, i) => lines.push(`  ${row.member}: ledger ${row.minor} → ${packet.vectors.after.L[i] ? packet.vectors.after.L[i].minor : "?"} · cache ${packet.vectors.before.K[i].minor} → ${packet.vectors.after.K[i] ? packet.vectors.after.K[i].minor : "?"}`));
  lines.push(`expected post-reconciliation hash ${packet.expectedPostReconciliationHash}`);
  return lines.join("\n");
};

const commands = {
  keygen: async () => {
    const pair = cryptoLib.generateKeyPair();
    fs.writeFileSync(need("out"), pair.privateKeyPem, { flag: "wx", mode: 0o600 });
    console.log(`public key: ${pair.publicKey}\nkey id:     ${pair.keyId}\nPrivate key written to ${opt("out")} — keep it offline and never share it.`);
  },
  "registry-sign": async () => {
    const envelope = signRegistry(readJson(need("payload")), cryptoLib.privateKeyFromPem(fs.readFileSync(need("key"))));
    writeCanonical(need("out"), envelope);
    console.log(`Signed registry written to ${opt("out")}.`);
  },
  lock: () =>
    withDb(async () => {
      const result = await lockByOperator({ groupId: need("group"), operatorId: need("operator") });
      console.log(`${result.action}: incident ${result.incidentId || "-"} · public reference ${result.publicRef || "-"}`);
      console.log("Inform the reviewer within 24 hours.");
    }),
  plan: () =>
    withDb(async () => {
      productionGate();
      const environment = recoveryMode();
      const { packet, packetHash } = await planRecovery(need("group"), {
        incidentId: need("incident"),
        operations: readJson(need("ops")),
        operatorId: need("operator"),
        reason: need("reason"),
        environment,
        database: mongoose.connection.db.databaseName,
        registryVersion: opt("registry-version") ? Number(opt("registry-version")) : undefined,
        commit: opt("commit"),
      });
      writeCanonical(need("out"), packet);
      console.log(`${summary(packet)}\npacket hash ${packetHash}\nWritten to ${opt("out")}.`);
    }),
  submit: async () => {
    const packet = readJson(need("packet"));
    const envelope = signSubmission({ packet, packetHash: packetHashOf(packet), privateKey: cryptoLib.privateKeyFromPem(fs.readFileSync(need("key"))) });
    writeCanonical(need("out"), envelope);
    console.log(`Submission for packet ${packetHashOf(packet)} written to ${opt("out")}.`);
  },
  review: async () => {
    const packet = readJson(need("packet"));
    const packetHash = packetHashOf(packet); // recomputed from the file itself
    const { registry } = verifyRegistry(readJson(need("registry")), { trust });
    const operator = registry.operators.find((o) => o.operatorId === packet.operatorId);
    if (!operator) throw cryptoLib.recoveryError("UNKNOWN_OPERATOR", "The packet's operator is not in the registry.");
    verifySubmission(readJson(need("submission")), { operatorPublicKey: operator.publicKey, packet, packetHash });
    const reviewerId = need("reviewer");
    const reviewer = reviewerAt(registry, reviewerId, Date.now());
    const key = cryptoLib.privateKeyFromPem(fs.readFileSync(need("key")));
    if (cryptoLib.rawPublicKey(key) !== reviewer.publicKey) throw cryptoLib.recoveryError("WRONG_KEY", "This key is not the reviewer's registry key.");
    console.log(`${summary(packet)}\npacket hash ${packetHash} (operator signature verified)`);
    if (!flag("approve")) return console.log("Not approved (pass --approve to sign an approval).");
    const hours = opt("hours") ? Number(opt("hours")) : 72;
    const payload = approvalPayload({ packet, packetHash, reviewerId, nowMs: Date.now(), validForMs: hours * 3600 * 1000, comments: opt("comments") || "" });
    writeCanonical(need("out"), signApproval(payload, key));
    return console.log(`Approval ${payload.approvalId} (valid until ${payload.expiresAt}) written to ${opt("out")}.`);
  },
  execute: () =>
    withDb(async () => {
      productionGate();
      const result = await executeRecovery({
        packet: readJson(need("packet")),
        submission: opt("submission") ? readJson(opt("submission")) : null,
        approval: opt("approval") ? readJson(opt("approval")) : null,
        registry: opt("registry") ? readJson(opt("registry")) : null,
        confirmDb: need("confirm-db"),
        operatorId: need("operator"),
      });
      console.log(`Completed steps: ${result.completed.join(", ") || "none (already done)"} · group ${result.unlocked ? "unlocked" : "still locked"}.`);
    }),
  verify: () =>
    withDb(async () => {
      productionGate();
      const result = await verifyIncident(need("incident"), { trust });
      console.log(result.ok ? "All records verify." : `Problems:\n- ${result.problems.join("\n- ")}`);
      process.exitCode = result.ok ? 0 : 1;
    }),
};

const main = async () => {
  if (!commands[command]) {
    console.error("Usage: node scripts/split-recovery/cli.js <keygen|registry-sign|lock|plan|submit|review|execute|verify> …");
    process.exitCode = 2;
    return;
  }
  await commands[command]();
};

main().catch((error) => {
  console.error(`Refused${error.code ? ` (${error.code})` : ""}: ${error.message}`);
  process.exitCode = process.exitCode || 1;
});
