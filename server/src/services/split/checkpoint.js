const { canonicalize, domainHash, hashValue, CONTEXTS } = require("./canonical");

/**
 * Ledger checkpoint integrity (phase-4 plan §4.5, S1; Step 4.4) — pure
 * functions shared by the model, the full reconciliation (R16), the write
 * path (§5 check 3) and checkpoint creation, so every place applies the
 * same rules.
 *
 * A checkpoint states: "after the first `sequence` entries of `group`'s
 * ledger (exactly `entryCount` = `sequence` entries), the members' ledger
 * balances were `balances`". `balances` holds the NON-ZERO members only,
 * sorted by member id (absent member = 0), so it has one representation.
 *
 * balancesHash = SHA-256( "daily-routine/split-settle/ledger-checkpoint/v1"
 *                         ‖ 0x00 ‖ canonical { v, group, sequence,
 *                         entryCount, balances[{ member, balanceMinor }] } )
 *
 * It is linked to the clean reconciliation that produced it: `reportId`
 * names a stored report with purpose "checkpoint", the same group and
 * sequence, `reportHash` = that report's hash = the domain hash of its
 * canonical text, a clean result, and an L vector whose non-zero rows are
 * exactly `balances`. A checkpoint whose own hash is right but whose
 * report doesn't match is invalid.
 *
 * These are integrity checks against mistakes and casual tampering of the
 * database, not signatures: someone able to rewrite the whole collection
 * consistently can also recompute hashes. That case is caught by the full
 * reconciliation, which always recomputes the ledger from sequence 1 and
 * compares every checkpoint with it (R16).
 */
const CHECKPOINT_VERSION = 1;
const CHECKPOINT_INTERVAL = 500; // entries between checkpoints (plan §4.5)
const OBJECT_ID = /^[a-f0-9]{24}$/;
const HASH = /^[a-f0-9]{64}$/;

const str = (value) => (value === null || value === undefined ? null : String(value));

/** Canonical rows: [{ member: hex, balanceMinor }] — throws on anything malformed. */
const canonicalRows = (balances) => {
  if (!Array.isArray(balances)) throw new Error("balances must be an array");
  const rows = balances.map((row) => ({ member: str(row && row.member), balanceMinor: row && row.balanceMinor }));
  for (let i = 0; i < rows.length; i += 1) {
    const { member, balanceMinor } = rows[i];
    if (!OBJECT_ID.test(member || "")) throw new Error("malformed member id");
    if (!Number.isSafeInteger(balanceMinor) || balanceMinor === 0) throw new Error("balance must be a non-zero safe integer");
    if (i > 0 && !(rows[i - 1].member < member)) throw new Error("balances must be sorted by member, each member once");
  }
  return rows;
};

/** Domain-separated hash of a checkpoint's content. */
const balancesHashOf = ({ group, sequence, entryCount, balances }) =>
  hashValue(CONTEXTS.ledgerCheckpoint, { v: CHECKPOINT_VERSION, group: str(group), sequence, entryCount, balances: canonicalRows(balances) }).hash;

/** Checkpoint rows from a reconciliation vector [{ member, minor }] (non-zero, sorted). */
const rowsFromVector = (vector) => {
  const rows = vector.filter((v) => v.minor !== 0).map((v) => ({ member: v.member, balanceMinor: v.minor }));
  rows.sort((a, b) => (a.member < b.member ? -1 : a.member > b.member ? 1 : 0));
  return rows;
};

/**
 * Problems with one checkpoint's own content (no report needed).
 * @returns string[] (empty = fine)
 */
const contentProblems = (cp, groupId) => {
  const problems = [];
  if (!cp || typeof cp !== "object") return ["not a checkpoint"];
  if (groupId !== undefined && str(cp.group) !== str(groupId)) problems.push("checkpoint of another group");
  if (!Number.isSafeInteger(cp.sequence) || cp.sequence < 1) problems.push("sequence is not an integer ≥ 1");
  if (cp.entryCount !== cp.sequence) problems.push("entryCount ≠ sequence");
  let rowsOk = true;
  try {
    canonicalRows(cp.balances);
  } catch (error) {
    rowsOk = false;
    problems.push(`balances: ${error.message}`);
  }
  if (!HASH.test(cp.balancesHash || "")) problems.push("balancesHash malformed");
  else if (rowsOk && problems.length === 0 && balancesHashOf(cp) !== cp.balancesHash) problems.push("balancesHash doesn't match the balances");
  if (!OBJECT_ID.test(str(cp.reportId) || "")) problems.push("reportId malformed");
  if (!HASH.test(cp.reportHash || "")) problems.push("reportHash malformed");
  return problems;
};

/**
 * Problems with the link between a checkpoint and its stored report.
 * @param report  the stored SplitReconciliationReport (lean) named by cp.reportId, or null
 */
const linkProblems = (cp, report) => {
  if (!report) return ["its reconciliation report is missing"];
  const problems = [];
  if (str(report._id) !== str(cp.reportId)) problems.push("report id differs");
  if (str(report.group) !== str(cp.group)) problems.push("report of another group");
  if (report.sequence !== cp.sequence) problems.push("report at another sequence");
  if (report.purpose !== "checkpoint") problems.push("report purpose is not checkpoint");
  if (report.reportHash !== cp.reportHash) problems.push("reportHash differs from the report");
  let body = null;
  try {
    body = JSON.parse(report.report);
    if (canonicalize(body) !== report.report) throw new Error("not canonical");
    if (domainHash(CONTEXTS.reconciliationReport, report.report) !== report.reportHash) problems.push("report text doesn't match its hash");
  } catch {
    problems.push("report text is not canonical JSON");
    return problems;
  }
  if (body.result !== "clean" || body.lockReason !== null) problems.push("report is not a clean reconciliation");
  if (body.group !== str(cp.group) || body.sequence !== cp.sequence || body.entryCount !== cp.sequence) problems.push("report body covers another group or sequence");
  const vector = body.vectors && Array.isArray(body.vectors.L) ? body.vectors.L : null;
  if (!vector || vector.some((v) => !v || typeof v.member !== "string" || !Number.isSafeInteger(v.minor))) problems.push("report has no safe ledger vector");
  else {
    let rows;
    try {
      rows = canonicalRows(cp.balances);
    } catch {
      rows = null;
    }
    if (!rows || canonicalize(rowsFromVector(vector)) !== canonicalize(rows)) problems.push("balances differ from the report's ledger vector");
  }
  return problems;
};

/** All problems (content + link). */
const checkpointProblems = (cp, report, groupId) => {
  const content = contentProblems(cp, groupId);
  if (content.length > 0) return content;
  return linkProblems(cp, report);
};

module.exports = {
  CHECKPOINT_VERSION,
  CHECKPOINT_INTERVAL,
  balancesHashOf,
  canonicalRows,
  rowsFromVector,
  contentProblems,
  linkProblems,
  checkpointProblems,
};
