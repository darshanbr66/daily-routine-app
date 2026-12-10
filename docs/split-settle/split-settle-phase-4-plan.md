# Split & Settle — Phase 4 Plan: Balances, Debt Simplification & Reconciliation

**Status:** Revision 3 — approved in principle; **awaiting final approval before implementation.** Nothing in this document is implemented yet.
**Scope:** group-level balances, pairwise balance breakdown, suggested payments (debt simplification), ledger reconciliation, checkpoints, automatic locks, controlled recovery with independent review.
**Out of scope:** settlements (Phase 5), outbox, notifications and emails (Phase 6), global `GET /balances` and the Home summary (Phase 7), module bottom bar, Notes.
**Related:** [Financial rules](split-settle-financial-rules.md) (normative) · [Database design](split-settle-database-design.md) · [Backend architecture](split-settle-backend-architecture.md) · [API](split-settle-api-specification.md) · [Security](split-settle-security-architecture.md) · [UI/UX](split-settle-ui-ux-guidelines.md) · [Testing](split-settle-testing-strategy.md) · [ADRs](split-settle-architecture-decisions.md) (ADR-022, ADR-023)

---

## 0. Decision log

### 0.1 Plan review decisions (approved 2026-12-08)

| # | Decision |
|---|---|
| P1 | Debt simplification is implemented in Phase 4 (it was listed for Phase 1 but never built). |
| P2 | Scheduled reconciliation uses a dedicated worker with database leases. No outbox before Phase 6. |
| P3 | Documentation that describes cached balances as displayed is corrected: the cache is never displayed. |
| P4 | `ledger.balancesView` (expense responses) becomes sequence-bounded and verified against the cache. |
| P5 | `GroupStatusBanner` wording corrected: financial operations are paused while locked; ownership transfer remains available. |
| P6 | Structural ledger failures are classified `reconciliation_failed`, never `cache_drift`. |
| P7 | `attachIncident` added; it never overwrites the original lock reason, time or origin. |
| P8 | Unique recovery index `{ incidentId, step }`. |
| P9 | Operators have their own identity type and never impersonate an application user. |
| P10 | Module bottom navigation deferred until its destinations exist. |
| P11 | Global `GET /balances` and the Home summary deferred to Phase 7. |
| P12 | Zero-balance former members may appear in the pairwise balance breakdown, never in suggested payments. |
| P13 | Ledger-append integrity checks are implemented, subject to performance testing (§5). |
| P14 | Full reconciliation runs on a schedule even when `ledgerSeq` has not changed. |
| P15 | Effort accepted at about four weeks (re-estimated in §13 after the safeguards). |
| P16 | Simplification = deterministic exact-match first pass, then largest-creditor/largest-debtor; never longer than the loop alone (§2). |
| P17 | UI terms: **"Pairwise balance breakdown"** and **"Suggested payments"**. Pairwise rows are never called debts or payments. |

### 0.2 Remaining decisions (approved)

| # | Decision |
|---|---|
| R1 | Checkpoint-relative member-balance checks on the write path. |
| R2 | Fail closed: if production snapshot reads are unavailable, the reconciliation worker stays disabled until a tested read-only-transaction fallback is approved. |
| R3 | The product-owner signing key is held by an **independent custodian**, separate from operator and reviewer. Without suitable independent people the production trust anchor stays empty and production recovery stays disabled. |
| R4 | Failed reconciliation reports and clean reports used before unlocking are stored (and, by S1/S7, clean reports that create checkpoints). |
| R5 | `expenseCount` mismatch is a warning only; it never locks a group by itself. |
| R6 | Members see a short **public incident reference**, never internal identifiers or operational details. |
| R7 | All financial amounts are hidden whenever a group is locked, even if the cache appears correct. |
| R8 | Recovery approvals are valid for 72 hours. |

### 0.3 Mandatory safeguards

| # | Safeguard | Where |
|---|---|---|
| S1 | Full reconciliation recomputes balances from the complete ledger and verifies every checkpoint; checkpoints are created only conditionally on the exact group sequence and report hash. | §4.5 |
| S2 | Worker leases have an owner, an expiry and a fencing token; a worker that has lost its lease cannot record results or change group state. | §4.6 |
| S3 | Operator, reviewer and key custodian are separate people; production recovery is disabled until all three roles exist. | §8.1 |
| S4 | Canonical serialization, signature encoding, domain separation and versioning are specified for every signed or hashed recovery artefact. | §8.3 |
| S5 | A separate short public incident reference; internal incident ids, database names, reviewer details and recovery information are never exposed. | §6.3 |
| S6 | Amounts are hidden on every response and UI surface while locked, including group lists, expense responses, replays, member details and previously loaded UI state. | §6, §9.4 |
| S7 | Reconciliation reports are append-only; every stored clean report is tied to its exact ledger sequence and report hash. | §4.4 |

### 0.4 Clarification Q1 — resolved (approved 2026-12-08)

R7 uses the **strict interpretation**: while a group is locked, recorded expense amounts are hidden as well as balances. Expense records stay visible read-only with their non-financial fields (description, category, date, notes, creator, member ids of payers and participants, status, version); every financial field is `null`. Receipt previews and downloads are refused while locked, because receipts can show amounts. Details in §6.2.

### 0.5 Implementation status

| Step | State |
|---|---|
| 4.1 | Done (simplification, pairwise netting, properties). |
| 4.2 | Done and approved 2026-12-09 (verified balances, redaction, locks, client cache purge). |
| 4.3 | Implemented and tested 2026-12-09; reviewed at Gate 0 (2026-12-10): `reconciliationCore.js` (pure, R01–R16, L/K/D/E, input digests), `reconciliation.service.js` (snapshot loader that fails closed; `recordResult` with an optional fence and ledgerSeq-conditional writes), `canonical.js` (§8.3 canonical JSON and domain hash), `SplitReconciliationReport` (append-only, approved unique index), `scripts/split-reconcile.js` (read-only: `--probe`, `--group`, `--json`). Not scheduled: nothing runs reconciliation automatically until the fenced worker (4.5). Production snapshot support is **not** established: run `scripts/split-reconcile.js --probe` against the real deployment before 4.5 enables anything. |
| 4.4 | Implemented and tested 2026-12-09; reviewed at Gate 0 (2026-12-10): `SplitLedgerCheckpoint` model (append-only, unique `{ group, sequence }`, content + report-link validation), `services/split/checkpoint.js` (shared rules), fenced checkpoint creation inside the clean recording (`recordResult`), write-path checks A–C in `ledger.append` (D unchanged), `scripts/bench-split-ledger.js` (`npm run bench:split-ledger`), `test/split/checkpoints.test.js` (`npm run test:split-checkpoints`, in `npm test`). **Checkpoint creation is staged:** it runs only when the caller passes a fence, and nothing passes one until the Step 4.5 lease worker. Until then no checkpoint is ever written in a deployment and check C uses the full member sum from sequence 1 (correct, but O(entries) — see §5). |
| Gate 0 | 2026-12-10: 4.3 and 4.4 reviewed against §4–5 (code matches). The full `npm test` passed 690/690. The earlier incomplete full run was killed by low machine memory; the token-expiry explanation was unproven and is withdrawn. |
| 4.5 | Done 2026-12-10: `SplitJobLease` (`split_job_leases`, no TTL), `services/split/leases.js`, `reconciliation.scheduler.js`, `workers.js` (started after `connectDB`), flag `SPLIT_RECONCILE_WORKER_ENABLED` (off by default; also requires the start-up snapshot probe), `reconcileGroup({ shouldAbort })`, `test/split/leases.test.js`. **Deviation from §4.6:** MongoDB refuses `$expr` in an upsert filter (code 224), so `acquire` is a pipeline update (`$replaceWith` + `$let`) that takes over a missing or expired lease by `$$NOW` and writes a random token. The caller holds the lease only if the stored token is its own. Expiry, the fence and renewal semantics are unchanged. |
| 4.6 | Done 2026-12-10: `scripts/split-recovery/{cli, crypto, trust, registry, packet, approval, steps}.js`, `SplitRecoveryAction` (append-only, unique `{ incidentId, step }` and `{ approval.approvalId, step }`), `lock.service.unlockForRecoveryInSession` (no other caller, no route), `ledger.buildDocs`/`correctionEntry`, recovery contexts and `parseCanonical` in `canonical.js`. Tests: `recoveryCrypto.test.js` (RFC 8032 vector 1, golden envelope, tampering, every binding) and `recovery.test.js` (every action end to end, resume, duplicates, append-only, production with a test anchor, reviewer independence, no route). **`trust.js` ships empty: production recovery is disabled.** Decisions made while implementing: entry and action ids in a packet are deterministic (`recovery-id/v1` of incident + name), so the post-reconciliation hash is predicted exactly. Steps are numbered per packet (a clean group gets a single `unlock` step 1). Execution accepts the group's primary **or** a related incident, so a new incident attached after a failed attempt can carry a new packet. The pre-unlock report sets `lastReconciled` without bumping `writeSeq`. Production mode is `SPLIT_ENV=production` **or** any non-local database host. |
| 4.7 | Done 2026-12-10: the test reconciler (`helpers/reconcile.js`) now also runs `reconcileGroup` after every scenario (clean, and its L equal to the oracle) — resolves conflict 3 below. `simulation.test.js` (500 seeded operations, all five methods, multiple payers, members leaving at zero; API = BigInt model = `reconcileModel` = test reconciler, suggestions = reference). Two-process tests with both workers running, and a lock racing writes on both instances. `scale.test.js`: balances p95 106 ms at 50 members / 5,000 expenses; reconciling 100,000 entries takes 6 s (window 300 s). **Deviation:** the scale suite takes ~8 min (≈ 90 ms per API write without checkpoints), so it runs as `npm run test:split-scale`, outside `npm test`. |
| 4.8 | Done 2026-12-10: group tabs Expenses · Balances · Members (`?tab=`); `BalancesTab` (position + reconciliation chip, diverging bars, former members collapsed, suggested payments, pairwise toggle following `defaultView`, recorded-payments line); `MemberBalanceSheet` (sentence, pairwise rows, history with running balance, infinite scroll); `charts/DivergingBar`; pure `lib/balanceView.js` + tests; balances invalidated after every money or membership write. Figures render only from a verified response the client has not seen hidden since. |
| 4.9 | Automated gate: see the consolidated report. The manual 375–1440 px viewport check could not be run in this environment (no browser tooling, and no non-production backend reachable without reading `.env`). It remains a manual release checklist item. |

**Step 4.3 semantics (as implemented).**
- **Verification metadata.** `lastReconciled { sequence, reportHash, reportId, at }` and the compatibility fields `lastReconciledSeq`/`lastReconciledAt` are written **only** by a clean run, conditional on the group still being at the snapshot's `ledgerSeq`. Failed, unavailable, stale, fenced-out, busy and duplicate outcomes never touch them. A clean run never unlocks.
- **Failures.** A failure on an unlocked group locks it with a new incident and public reference. On a locked group it attaches its incident without changing the original reason, time, origin or reference (P7). Each failure appends a `failure` report.
- **Duplicates.** A rerun is recorded once when either:
  - the identical report (same `reportHash`) is already stored at that sequence; or
  - the group is **still locked** and the latest failure at that sequence has the same body apart from `writeSeq`. The lock itself bumps `writeSeq`.
- **What the report binds.** The body includes `inputs`: domain-separated digests (context `reconciliation-input/v1`) of the group's financial fields, every ledger entry, the expense documents' financial fields, checkpoints and recovery actions. Two failures are "the same" only when the same data gave the same findings. An unlocked group is never deduplicated.
- **Outcomes that record nothing.** A result is not recorded when the group moved past the snapshot (`stale`), the fence fails (`fenced_out`), or the transaction keeps conflicting past its 5 s budget (`busy`).
- **Runs that fail closed.** `reconcileGroup` returns `unavailable` with no result when any of the following happens: snapshot unsupported, snapshot too old or unavailable (codes 239/246), the snapshot time moves, a read error, the time budget is exceeded, or an internal core error.
- **Shapes expected from later steps** (checked strictly; malformed data is an R16/R09 finding, never ignored):
  - checkpoints (4.4): `{ group, sequence ≥ 1, entryCount = sequence, balances[{ member, balanceMinor }] }`, members unique, safe integers;
  - recovery actions (4.6): `{ _id, group, ledgerEntryIds[] }`. A correction counts only when the action named by its `source.id` belongs to the group and lists it.

  4.4 must add verification of `balancesHash`/`reportHash` linkage; R16 already compares every checkpoint's contents with the ledger prefix recomputed from sequence 1.

**Step 4.4 semantics (as implemented).**
- **Schema** (`split_ledger_checkpoints`): `{ group, sequence ≥ 1, entryCount = sequence, balances[{ member, balanceMinor }], balancesHash, reportId, reportHash, createdAt }`. `balances` holds non-zero members only, sorted by member id (absent = 0), non-zero safe integers. `balancesHash` = SHA-256(`"daily-routine/split-settle/ledger-checkpoint/v1"` ‖ 0x00 ‖ canonical { v: 1, group, sequence, entryCount, balances }). Unique `{ group: 1, sequence: 1 }`; no TTL; append-only via `preventMutation`.
- **Report linkage** (`checkpoint.js` → `linkProblems`, used by the model, R16 and the write path): the report exists; same `_id`, group and sequence; `purpose: "checkpoint"`; `reportHash` equal on both sides **and** equal to the domain hash of the stored canonical text; the body is `result: "clean"`, `lockReason: null`, for the same group, sequence and entry count; and its L vector's non-zero rows equal `balances`. A self-consistent checkpoint with a wrong report is invalid.
- **Creation** (`createCheckpointIfDue`): in the clean recording's transaction, in the order (a) fence, (b) group update conditional on `{ _id, ledgerSeq: sequence }`, (c) `checkpoint` report with the run's `reportHash`, (d) checkpoint, then `lastReconciled.reportId` (also conditional on `ledgerSeq`; a miss aborts all). Due when `sequence − latest.sequence ≥ 500` (or `sequence ≥ 500` with none). Outcomes reported on the clean result as `checkpoint: { created: true, sequence }` or `{ created: false, reason: "fence_required" | "group_locked" | "not_clean" }`. Never from a failed, unavailable, stale, fenced-out or altered result (those are refused before any write); never on a locked group; never unlocks.
- **Write path** (`ledger.append`, before inserting; `first` = first reserved sequence): A `countDocuments({ group, sequence < first }) = first − 1`; B no entry with `sequence ≥ first`; C for each touched member, checkpoint balance + Σ postings in (checkpoint.sequence, first) = cache, using the group's latest checkpoint **by sequence**, which must be < `first` and pass content + linkage validation (an invalid one fails the write, never skipped, never replaced by an older one), exact BigInt arithmetic, any non-safe-integer posting of a touched member fails; D Σ cache = 0 after the update (unchanged). A–C failures lock `cache_drift` only when C alone failed on a plain cache mismatch (valid checkpoint, safe postings); an invalid checkpoint or a non-safe-integer posting is ledger corruption → `reconciliation_failed` (P6), as is any A or B failure; D keeps `ledger_invariant`. Response: 423 with the public reference only.
- **Fencing (staged for 4.5).** No caller passes a fence yet: `scripts/split-reconcile.js` stays read-only and there is no route. A due checkpoint without a fence is reported as `fence_required` and nothing about it is written; the clean `lastReconciled` recording itself is unchanged from 4.3. 4.5 activates creation by passing its lease check as `fence`.
- **Index change in check C.** The planning benchmark assumed `{ group, postings.member, sequence }` serves check C; the first draft's `$match` filtered only on `{ group, sequence }` and read every entry in the range. The member filter is now in the first stage (no new index).

**Document conflicts found during 4.3 and their resolution** (this plan wins):
1. Financial rules §11.2 and backend architecture §6.7 say a script run records failures and locks the group. §4.6 requires every write of a run to be fenced by a lease, which arrives in 4.5. So `scripts/split-reconcile.js` is **read-only** in 4.3 and records nothing. Recording is available only through `recordResult` (fence parameter) for the 4.5 worker and the 4.6 tooling.
2. Backend architecture §6.7 says the failure log carries "all vectors". Following §4.4, the vectors live in the stored report. The log carries codes, the incident, the report id and the hash (no amounts).
3. Testing strategy §2.4 says every integration scenario is followed by `reconcileGroup`. The Phase 3 suites still use the independent test reconciler. Wiring `reconcileGroup` into every suite is part of 4.7 (test suites).
4. An earlier 4.3 draft also wrote `lastReconciled` on failures. That contradicted §4.4 ("clean runs … update only `group.lastReconciled`") and was removed.

---

## 1. Findings from the existing implementation

Reused as is: `engine/netting.js` (`computeEdges`, `entryFromNets`, `negateEntry`, `assertEdgesMatchPostings`), `ledger.service.append` (gate-reserved sequences, cache `$inc`, Σ cache = 0 check), `groupGate`, `runFinanceTransaction`, `lock.service.lockGroup`, `access.service` (active / former / none), `financialGuards`, `expense.service` (edit = reversal + new entry; `assertAllActive` protects former members on edit, delete and restore), the test reconciler `test/split/helpers/reconcile.js` (kept as an independent oracle).

Conflicts found and how this plan resolves them:

| # | Conflict | Resolution |
|---|---|---|
| C1 | Roadmap/testing list `simplify` in Phase 1; it does not exist | P1: built in Phase 4 |
| C2 | Roadmap: scheduled reconciliation via outbox; outbox deferred to Phase 6 | P2: lease-based worker |
| C3 | Backend §9 says the header shows cached balances; ADR-005 and code never display the cache | P3: docs corrected |
| C4 | `ledger.balancesView` is not sequence-bounded or cache-verified | P4 |
| C5 | Banner says ownership changes pause while locked; transfer is allowed (API §3.11b, `group.service.js`) | P5 |
| C6 | Posting to a non-member is reported as `cache_drift` | P6 |
| C7 | `lockGroup` is a no-op on a locked group; no way to attach an incident | P7 |
| C8 | Recovery steps "keyed by incident + step" without a field or index | P8 |
| C9 | `lockedBy` allowed only `"system"` or a user id | P9 |
| C10 | `RECOVERY_REVIEWERS` location and group-independence check unspecified | §8 (signed registry, account disclosure) |
| C11 | Bottom bar planned for Phase 4 without destinations | P10 |
| C12 | `GET /balances` and Home summary in the Phase 4 roadmap | P11 |
| C13 | Zero-balance former members with pairwise rows undocumented | P12 |
| C14 | Write path checked only Σ cache = 0 | P13, R1 |
| C15 | Scheduled reconciliation only on `ledgerSeq` change misses tampering with old entries | P14 |
| C16 | Phase 4 estimate 1.5 weeks | §13 |
| C17 | Locked groups currently still show amounts when the cache agrees | R7, S6 |

---

## 2. Balances, pairwise breakdown and suggested payments

### 2.1 Member balances
`Balance(m) = Σ deltaMinor` over the group's ledger entries with `sequence ≤ S`, where `S` is the group's `ledgerSeq` read once from the group document (the snapshot argument already used by `balance.service`). Direction: `> 0` owed (`"owed"`), `< 0` owes (`"owes"`), `0` settled (`"settled"`); the API returns `direction` so clients never infer it from a sign.

### 2.2 Pairwise balance breakdown
1. `$unwind edges` of entries with `sequence ≤ S`; group by `(from, to)`; `$sum amountMinor`.
2. For each unordered pair `net = Σ(a→b) − Σ(b→a)`; positive → row `a→b`, negative → `b→a`, zero → no row.
3. Order: `amountMinor DESC`, `from ASC`, `to ASC` (member-id hex order).

No rounding occurs: all rounding happened once in `allocate` when each expense was posted; this step only adds and subtracts integer edges. Multiple payers and all five split methods are covered because every expense entry's edges come from `computeEdges(nets)` (financial rules §5.2).

**Proof of B-2 (rows reconcile with balances).** For each entry, Σ incoming − Σ outgoing edges = the member's posting (N-2, asserted on write and in reconciliation). Flow is additive across entries, so summed edges reproduce `Balance(m)`. Replacing opposite edges `(a→b: x, b→a: y)` by `(a→b: x − y)` leaves both members' flows unchanged. Reversals swap direction and cancel exactly.

UI copy must not attribute a row to a particular expense: with several payers, rows come from the deterministic two-pointer decomposition, not proportional attribution.

### 2.3 Suggested payments (`engine/simplify.js`)
```
simplify(balances)            // [{ memberId, balanceMinor }]; safe integers; Σ = 0, else ENGINE_INVARIANT_VIOLATION
  B = non-zero balances, sorted by memberId
  A = exactFirst(B)
        repeat: for creditors in (amount DESC, id ASC): debtors with |amount| equal → take lowest id
                → transfer; remove both; restart. No match left → loopOnly(remaining)
  G = loopOnly(B)
        repeat: c = largest creditor (amount DESC, id ASC); d = largest debtor (|amount| DESC, id ASC)
                x = min(c, |d|); emit { from: d, to: c, amountMinor: x }; members at 0 drop out
  return |A| ≤ |G| ? A : G
```
Zero-balance members (including zero-balance former members, P12) never appear. Suggestions are a view: they are never written to the ledger.

| Property | Proof |
|---|---|
| Balances unchanged | Each transfer of x lowers a creditor and raises a debtor by x; both phases end with every balance at 0, so Σ in − Σ out of the output = every input balance. |
| ≤ n − 1 transfers | Each loop transfer zeroes ≥ 1 member, the last zeroes 2; an exact pair is 1 transfer for 2 members: total ≤ p + (k − 1) ≤ n − 1. |
| No zero or negative suggestion | x = min of two strictly positive amounts; exact pairs move a positive amount. |
| Integers only | Only `min`, subtraction and comparison of safe integers; no division. File listed in `check-money-code.js` `REQUIRED_FILES`. |
| Deterministic | Sorted input, total orders with member-id tie-breaks, fixed final rule. |
| Never more transfers than loop-only | By construction. |
| Exact pass keeps the minimum reachable | Minimum transfers = n − (maximum number of zero-sum blocks). A cancelling pair {c, d} can always be its own block in some optimal partition (same block: splitting it off cannot reduce the count; different blocks: merge both and split the pair off — same count). Inductively, removing exact pairs first preserves the global minimum. |

Evidence gathered during planning: exact-first was never worse than loop-only in 300,000 random cases and in exhaustive enumeration of every 5–8-member vector with small values (~440,000 cases); it was better in ~2% of random cases. No general proof of "≤ loop-only" without the final comparison is claimed, so the comparison stays. Global minimality is not guaranteed (NP-hard).

---

## 3. Worked examples

| | Input | Pairwise balance breakdown | Suggested payments |
|---|---|---|---|
| SIM-1 | A owes B ₹100, B owes C ₹100 | A→B ₹100, B→C ₹100 | **A → C ₹100** |
| WE-1 (multiple payers) | Dinner ₹900: A paid 600, B paid 300, equal A/B/C → edge C→A ₹300. Taxi ₹600: C paid, equal B/C → edge B→C ₹300. Balances A +₹300, B −₹300, C ₹0 | C→A ₹300, B→C ₹300 | **B → A ₹300** |
| WE-2 (tie-break) | A +₹100, B +₹100, C −₹100, D −₹100 | — | C→A ₹100, D→B ₹100 (never C→B / D→A) |
| WE-3 (3 creditors) | A +₹200, B +₹200, E +₹300, C −₹300, D −₹400 | — | Loop only: D→E 300, C→A 200, C→B 100, D→B 100 (4). Exact-first: **C→E 300, D→A 200, D→B 200** (3, returned) |
| WE-4 (one paisa) | ₹100 paid by A, equal A/B/C (A 3334, B 3333, C 3333); ₹100 paid by B, equal A/B/C (A 3334 again). Balances A +₹33.32, B +₹33.34, C −₹66.66 | A→B ₹0.01, C→A ₹33.33, C→B ₹33.33 | C→B ₹33.34, C→A ₹33.32 |
| WE-5 (former member) | A paid ₹100 for C (C→A ₹100); B paid ₹100 for A (A→B ₹100); A's balance 0, A leaves | C→A ₹100, A→B ₹100 — rows tagged "left the group" | **C → B ₹100**; A never appears |

---

## 4. Reconciliation

### 4.1 Views
`reconciliation.service` = a database loader around a **pure core** `reconcileModel({ group, entries, expenses, checkpoints })`. The same core predicts post-recovery outcomes (§8.4).

| View | Source | Must equal |
|---|---|---|
| **L** ledger | Σ postings, streamed from sequence 1 | Truth |
| **K** cache | `members[].balanceMinor` | L, per member |
| **D** documents | `engine.computeExpense` over the stored current input of each active expense (settlements from Phase 5) | L per source document; also the stored `shares`/`payers` |
| **E** edges | Σ in − Σ out of edges | L |

### 4.2 Checks

| Code | Check | Severity |
|---|---|---|
| R01 | Sequences exactly `1..ledgerSeq` (gaps, duplicates, entries beyond `ledgerSeq`) | critical |
| R02 | Entry shape: safe non-zero postings, no member twice, members belong to the group, currency, kind/source combination | critical |
| R03 | Σ postings = 0 per entry (N-1) | critical |
| R04 | Edges positive and consistent with postings (N-2) | critical |
| R05 | Reversals: same group, exact negation, at most one per target, no reversal of a reversal | critical |
| R06 | Each active expense: exactly one un-reversed `expense` entry at its current version; `currentLedgerEntry` points to it | critical |
| R07 | Deleted expense: no un-reversed entry | critical |
| R08 | D = L per source document; engine recompute = stored shares/payers | critical |
| R09 | No orphan sources; every `correction` linked to a recovery action that lists it | critical |
| R10 | No `settlement`/`waiver`/`settlement_reversal` entries (Phase 4) | critical |
| R11 | Σ L = 0 | critical |
| R12 | E = L | critical |
| R13 | K = L per member (offsetting errors included) | `cache_drift` |
| R14 | Former members' balances are 0 | critical |
| R15 | `expenseCount` = number of active expenses | warning — never locks (R5) |
| R16 | Every checkpoint equals the prefix of the complete ledger at its sequence (count and per-member balances) | critical (S1) |

Any `cache_drift` or `critical` finding → lock (`reason: "cache_drift"` only if R13 is the **only** failing check; otherwise `"reconciliation_failed"`, P6).

### 4.3 Consistent snapshot
Reads use one snapshot session, `mongoose.startSession({ snapshot: true })`: all collections are read at one cluster time, without a transaction (no 60 s lifetime limit), without the write gate, and without conflicting with writers.

Verified during planning on the test setup — mongoose 9.7.3, MongoDB driver 7.2.0, mongodb-memory-server 10.4.3 running MongoDB **7.0.24** as a single-node replica set; `minSnapshotHistoryWindowInSeconds = 300`, `transactionLifetimeLimitSeconds = 60`: a snapshot session pinned its read time, and documents inserted afterwards in the same and in another collection were invisible to `find` and `aggregate`.

Rules:
- A run must finish within the snapshot window (300 s); `SnapshotTooOld` → the run fails closed (nothing recorded, logged, retried later).
- **Production is not yet verified.** The worker performs the same read-only probe at start-up; if it fails, the worker stays disabled and logs `[split] RECONCILE_SNAPSHOT_UNAVAILABLE` (R2). `scripts/split-reconcile.js --probe` performs the probe on demand. A read-only-transaction fallback requires separate approval.

### 4.4 Reports (append-only, S7)
A report is canonical JSON (§8.3) containing: `v`, group id, `sequence` (= the snapshot's `ledgerSeq`), `writeSeq`, entry count, L/K/D/E vectors, sorted findings, checkpoint verification results. No names, emails or timestamps inside the hashed body. `reportHash = SHA-256(domain "daily-routine/split-settle/reconciliation-report/v1" ‖ 0x00 ‖ canonical bytes)`.

Stored in `split_reconciliation_reports` for three purposes only: `failure`, `checkpoint`, `pre_unlock` (R4). Each stored clean report carries its exact `sequence` and `reportHash`; storage is conditional on the group still being at that `ledgerSeq` (§4.6). Clean runs that store nothing update only `group.lastReconciled` (fenced, §4.6) with the computed `reportHash`; that hash is evidence only when a stored report with the same hash exists.

### 4.5 Checkpoints (R1, S1)
`split_ledger_checkpoints { group, sequence, entryCount, balances[{ member, balanceMinor }] (sorted), balancesHash, reportId, reportHash, createdAt }` — append-only.

- **Created** only from a clean full reconciliation, and only when ≥ 500 entries have been added since the latest checkpoint (or none exists), in **one transaction** that (a) passes the fence check (§4.6), (b) updates the group with the filter `{ _id, ledgerSeq: sequence }`, (c) inserts the `checkpoint` report with that `reportHash`, (d) inserts the checkpoint referencing `reportId` and `reportHash`. Any mismatch aborts everything.
- **Verified** by every full reconciliation: L is always recomputed from sequence 1 (never seeded from a checkpoint), and at each checkpoint's sequence the running count and per-member prefix sums must equal the checkpoint (R16). One streaming pass covers all checkpoints.
- **Used** by the write path (§5): latest checkpoint with `sequence < first`; its `entryCount` must equal its `sequence`.
- Tampering with a checkpoint or with an entry before it is caught by the next full reconciliation (≤ 24 h, P14) and, for added or deleted entries, by the write path's full count check.

### 4.6 Reconciliation worker and leases (P2, S2)
`split_job_leases { _id: "reconcile:<groupId>", owner, fence, expiresAt, acquiredAt, renewedAt }`; no TTL (fences must never reset).

- **Owner** = `<hostname>:<pid>:<random 64-bit hex>`, fixed per process.
- **Time** = the database server's clock (`$$NOW`) for every comparison and expiry; process clocks are never used.
- **Acquire** (atomic): `findOneAndUpdate({ _id, $expr: { $lte: ["$expiresAt", "$$NOW"] } }, [{ $set: { owner, expiresAt: { $add: ["$$NOW", 120000] }, acquiredAt: "$$NOW", fence: { $add: [{ $ifNull: ["$fence", 0] }, 1] } } }], { upsert: true, returnDocument: "after" })`. A duplicate-key error on the upsert = another worker won; give up. The returned `fence` is this worker's token.
- **Renew** every 30 s while running: conditional update on `{ _id, owner, fence, expiresAt > $$NOW }`; failure → stop the run immediately, record nothing.
- **Fenced writes.** Every write a run makes (recording `lastReconciled`, storing a report, creating a checkpoint, locking a group, attaching an incident) happens inside a transaction whose **first** operation is `updateOne({ _id: lease, owner, fence, $expr: { $gt: ["$expiresAt", "$$NOW"] } }, { $set: { renewedAt: "$$NOW" } })` and requires `matchedCount = 1`. Because that is a write to the lease document, a concurrent takeover (which also writes it) conflicts inside MongoDB and one transaction aborts. A worker that has lost its lease therefore cannot commit anything. Its findings are logged; the new lease holder re-runs the reconciliation and reaches the same result.
- **Group writes** in the same transaction are additionally conditional on the snapshot's `ledgerSeq`, so a result for an older sequence is never recorded.
- **Release**: set `expiresAt = $$NOW` with the owner/fence filter.
- **Selection**: every 5 minutes (± jitter), each process picks up to 20 due groups: `status ∈ {active, archived}` and (`ledgerSeq > lastReconciled.sequence` or `lastReconciled.at < now − 24 h` or never reconciled), oldest first.
- Runs only when `SPLIT_SETTLE_ENABLED=true` and the snapshot probe passed.

In-request locks (write-path invariant failures, read-path drift) are not worker results and do not use leases.

---

## 5. Write-path integrity checks (P13, R1)

Inside `ledger.append`, in the existing transaction, before inserting:

1. **Sequence count:** `countDocuments({ group, sequence: { $lt: first } }) = first − 1` (whole range, index-only).
2. **Nothing beyond:** no entry with `sequence ≥ first`.
3. **Checkpoint-relative member check** for each member the new entries touch: `checkpoint.balance(m) + Σ postings(m) with sequence in (checkpoint.sequence, first) = cache(m)`. Without a checkpoint, the full member sum is used.
4. Existing: Σ cache = 0 after the update.

Any failure is a ledger-invariant error: the transaction aborts and `withLedgerLock` locks the group (`reconciliation_failed`, or `cache_drift` when only check 3 failed).

Benchmark during planning (local replica set, inside a snapshot transaction, 15 runs, one group of the given size, 3 postings per entry, 10 members):

| Entries | Count (1) | Beyond (2) | Full sum, 2 members | Full group sum (reference) |
|---|---|---|---|---|
| 100 | 1.1 ms (p95 4.3) — 100 keys, 0 docs | 0.8 ms | 1.4 ms — 62 keys / 40 docs | 1.9 ms |
| 1,000 | 1.8 ms (3.1) — 1,000 keys | 0.7 ms | 4.5 ms — 602 / 400 | 7.5 ms |
| 10,000 | 10.9 ms (13.9) — 10,000 keys | 0.8 ms | 37.7 ms (51.5) — 6,002 / 4,000 | 64 ms |
| 100,000 | 95 ms (116) — 100,000 keys | 0.8 ms | 397 ms (507) — 60,002 / 40,000 | 651 ms |

**Measured at Step 4.4 (2026-12-09)** — `npm run bench:split-ledger`: 12th Gen Intel Core i5-1235U (12 logical CPUs), 16 GiB, Windows 11 (x64), Node 20.20.1, mongoose 9.7.3, **MongoDB 7.0.24** (WiredTiger) as a single-node replica set started by mongodb-memory-server on the same laptop. One group of 10 members, 3 postings per entry, 3 touched members; a real report-linked checkpoint at N − 499 (worst case under the 500-entry interval; none at N = 100). Each repetition: snapshot transaction → gate-like `$inc` of ledgerSeq → each check with the real `ledger.service` functions → one real `append` → abort (the ledger stays at N). 3 warm-up + **30 measured repetitions**; times are median / p95 in ms; keys / docs examined from `explain("executionStats")`.

| Entries | A count | B beyond | C member (checkpoint-relative) | ref: full sum, 3 members | ref: full group sum | **A+B+C combined** | append total |
|---|---|---|---|---|---|---|---|
| 100 (no checkpoint) | 2.7 / 4.9 — 101 keys, 0 docs | 2.3 / 3.2 — 0 / 0 | 5.9 / 9.1 — 91 / 90 | 3.6 / 5.4 — 91 / 90 | 4.6 / 7.1 — 100 / 100 | **9.5 / 17.3** | 19.9 / 30.3 |
| 1,000 | 2.4 / 3.9 — 1,001 / 0 | 1.6 / 2.8 — 0 / 0 | 8.4 / 15.3 — 452 / 449 | 7.6 / 11.5 — 901 / 900 | 11.5 / 21.8 — 3,000 / 1,000 | **13.1 / 17.9** | 20.6 / 30.3 |
| 5,000 (product target; separate run) | 6.4 / 11.4 — 5,001 / 0 | 2.1 / 4.1 — 0 / 0 | 11.0 / 20.5 — 452 / 449 | 39.2 / 143 — 4,501 / 4,500 | 65.6 / 262 — 15,000 / 5,000 | **18.7 / 52.1** | 29.4 / 85.8 |
| 10,000 | 10.0 / 14.5 — 10,001 / 0 | 1.8 / 3.8 — 0 / 0 | 9.8 / 15.4 — 452 / 449 | 72.4 / 126 — 9,001 / 9,000 | 138 / 211 — 30,000 / 10,000 | **20.9 / 29.0** | 27.7 / 45.6 |
| 100,000 | 80.3 / 118 — 100,001 / 0 | 1.9 / 3.9 — 0 / 0 | 9.5 / 16.0 — 452 / 449 | 715 / 1,232 — 90,001 / 90,000 | 1,391 / 2,557 — 300,000 / 100,000 | **92.1 / 136** | 101 / 147 |

Findings: check C is flat (~10 ms, 449 docs) at every size because it reads only the ≤ 499 entries after the checkpoint that touch the members; without a checkpoint it would cost 72 ms at 10,000 and ~0.7 s at 100,000. Check A is the only part that grows (index-only, ~0.8 µs per entry), so the combined overhead is ~19 ms median at the 5,000-entry product target and ~92 ms at 100,000 — reasonable for a user-initiated write. In the separate 5,000 run the p95 values were noisier (52 ms combined). Limitations: a developer laptop with the database on the same machine (no network latency), a synthetic distribution (with 10 members and 3 postings per entry, ~90 % of entries touch at least one of 3 members — a worst case for C), and the 30 repetitions run back to back on one group. **Until the 4.5 worker creates checkpoints, deployments run check C from sequence 1** (the "full sum, 3 members" column). Production-like hardware is still to be measured at the gate (4.9).

With checkpoints, check 3 costs O(entries since the latest checkpoint) — bounded by the 500-entry checkpoint interval (≈ 2–5 ms) — instead of up to ~0.4–0.5 s at 100,000 entries. Checks 1 and 2 stay full-range. No check is removed. The benchmark becomes `npm run bench:split-ledger` (not part of `npm test`); results are recorded at the Phase 4 gate, including production-like hardware if available.

---

## 6. Balance responses, redaction and locks

### 6.1 Verified, sequence-bounded balances (P4)
Every response containing a balance-type figure — `GET /groups`, `GET /groups/:id`, every group view returned by writes, `GET /groups/:id/balances`, `GET /groups/:id/balances/:memberId`, expense write responses, and all idempotent replays — is built by one function, `balance.service.verifiedBalances(group)`:

1. Read the group document once (`S`, cache, lock state).
2. If the group is **locked** → no figures (`balanceStatus: "locked"`, §6.2).
3. Σ ledger with `sequence ≤ S`; count with `sequence ≤ S` must be `S`; nothing beyond `S`.
4. Compare every member with the cache.
5. Any failure → `balanceStatus: "unverified"`, no figures, lock the group (`cache_drift` / `reconciliation_failed`).
6. Otherwise `balanceStatus: "verified"` with the ledger figures and `asOfSequence: S`.

### 6.2 Redaction while locked (R7, S6)
A single serializer step, `redactFinancials(view, group)`, runs last for every Split & Settle JSON response. When `balanceStatus ≠ "verified"` (locked or unverified) it sets to `null` every balance-type figure: `me.balanceMinor`, `members[].balanceMinor`, `myBalanceMinor`, `balances[].balanceMinor`, `direction`, `pairwiseBreakdown`, `suggestedPayments` (empty lists), member-detail `balanceMinor`, `runningBalanceMinor`, `deltaMinor`, `totals.*Minor`, and the `balances` block of expense responses. The `423 GROUP_LOCKED` error body carries no amounts. A route-enumeration test asserts this for every route and access level (§10).

**Recorded expenses while locked (Q1, strict).** Every expense representation — list items, detail, create/edit/delete/restore responses, idempotent replays, revision snapshots, and `details.current` of conflict errors — is returned with `financialsHidden: true` and:

| Field | While locked |
|---|---|
| `amountMinor` | `null` |
| `payers[]` | `{ memberId, paidMinor: null }` (who paid stays visible) |
| `shares[]` | `{ memberId, shareMinor: null }` (who took part stays visible) |
| `splitMethod` | kept (not an amount) |
| `splitInput` | only member lists kept: `participants`; `exact[].amountMinor`, `percent[].bps`, `shares[].shareUnits` → `null`; `items[]` → `{ label, amountMinor: null, consumers: [{ memberId, shareUnits: null }] }`; `adjustments` → all four `null` |
| `details` (itemized breakdown) | `null` |
| `receipts[]` | `[]`, plus `receiptCount` and `receiptsHidden: true` |
| description, category, expenseDate, notes, status, version, createdByMember, timestamps, permissions | unchanged |

Receipt downloads (`GET …/receipts/:fileId`) answer `423 GROUP_LOCKED` while locked (no bytes, no metadata). `POST /preview` for a locked group answers `423` (expenses can't be added anyway). Redaction is applied to the **response view only**; stored documents are never changed. The server is the authority; the client additionally refuses to render any financial field of a group whose latest response is locked (§9.4).

### 6.3 Locks, incidents and the public reference (P5–P7, P9, R6, S5)

```js
financialLock: {
  state: "unlocked" | "locked",
  reason: "cache_drift" | "reconciliation_failed" | "ledger_invariant" | "operator",
  incidentId: String | null,            // internal: "INC-YYYYMMDD-<8 hex>"
  publicRef: String | null,             // public: "R-XXXX-XXXX" (8 Crockford base32 chars, 40 random bits)
  lockedAt: Date,
  lockedBy: "system" | "operator",      // existing "system" values stay valid
  lockedByOperatorId: String | null,    // "op:<id>" from the signed registry; never a user id
  relatedIncidents: [{ incidentId, reason, at }]   // ≤ 20; further ones only in reports
}
```
- `lockGroup` (system or operator) generates `incidentId` and `publicRef`.
- `attachIncident(groupId, incidentId)`: sets `incidentId` only when it is null; otherwise appends to `relatedIncidents`. It never changes `reason`, `lockedAt`, `lockedBy` or `publicRef`. Writes activity `lock_incident_attached`.
- Unlock resets the lock to `unlocked`. Lock history stays in append-only records: activity (`group_locked`, `lock_incident_attached`, `group_unlocked` — carrying only `publicRef`), reports and recovery actions (carrying internal ids).
- **Exposed to members:** `{ locked: true, message, reference: publicRef, since: lockedAt (date only) }`. Never `incidentId`, `reason`, database names, reviewer details, findings, vectors or recovery steps. The operator maps `publicRef` → incident via the reports collection.

### 6.4 Endpoints

`GET /groups/:groupId/balances?view=suggested|pairwise` — active members; former members get only their own row.
```json
{ "currency": "INR", "asOfSequence": 214, "source": "ledger", "balanceStatus": "verified",
  "reconciliation": { "state": "verified" | "checking" | "under_review", "lastReconciledAt": "…" },
  "financialLock": { "locked": false },
  "balances": [ { "memberId": "A", "status": "active", "balanceMinor": 60000, "direction": "owed" } ],
  "suggestedPayments": [ { "fromMemberId": "C", "toMemberId": "A", "amountMinor": 60000 } ],
  "pairwiseBreakdown": [ { "fromMemberId": "C", "toMemberId": "A", "amountMinor": 60000, "involvesFormerMember": false } ],
  "defaultView": "suggested",
  "pendingSettlements": [] }
```
`defaultView` follows `settings.simplifyDebts`. The earlier draft field `debts` is replaced by `suggestedPayments` and `pairwiseBreakdown` (API spec updated). Locked/unverified: `balanceStatus` `"locked"`/`"unverified"`, figures `null`, lists empty, `financialLock` with `reference` and `since`.

`GET /groups/:groupId/balances/:memberId?cursor=…` — a member's balance, their pairwise rows and ledger history (`sequence, kind, expenseId, description, deltaMinor, runningBalanceMinor, createdAt`, 20 per page). Active members: any member. Former members: only themselves (else 404). Redacted while locked.

No endpoint can lock, unlock, reconcile or correct.

---

## 7. Automatic locking and scheduled reconciliation summary

| Trigger | Reason | Incident |
|---|---|---|
| Write-path invariant failure | `ledger_invariant` / `reconciliation_failed` / `cache_drift` | New (or attached) |
| Read-path verification failure | `cache_drift` / `reconciliation_failed` | New (or attached) |
| Worker or script reconciliation failure | per §4.2 | New (or attached); failure report stored |
| Operator `lock` | `operator` | Required argument |

Nothing unlocks automatically. A clean run on a locked group is recorded (fenced) but never unlocks.

---

## 8. Recovery and independent review

### 8.1 Roles (S3, R3)

| Role | Holds | May not |
|---|---|---|
| **Operator** | Database access; operator Ed25519 key | Approve; hold the custodian key; be a reviewer |
| **Reviewer** | Reviewer Ed25519 key; no database access | Be the operator or custodian; be a member (any status) of the affected group |
| **Key custodian** | Product-owner (registry) Ed25519 key | Be the operator or a reviewer |

The custodian key's fingerprint is pinned in `server/scripts/split-recovery/trust.js`. **It ships empty**: production recovery is disabled (only read-only reconciliation, `--probe` and `lock` work) until three independent people hold the three roles. Changing the pin is a reviewed code change.

### 8.2 Signed registry
`recovery-registry.json` (private operations repository), signed by the custodian:
```json
{ "type": "split-recovery-registry", "v": 1, "registryVersion": 3, "issuedAt": "2026-12-08T10:00:00Z",
  "custodian": { "id": "cust:…", "keyId": "ed25519:<hex>" },
  "operators": [ { "operatorId": "op:…", "publicKey": "<base64url>", "validFrom": "…", "validUntil": null } ],
  "reviewers": [ { "reviewerId": "rev:…", "publicKey": "<base64url>", "validFrom": "…", "validUntil": null,
                   "designationRef": "reviewers/<name>.md@<commit>",
                   "appAccounts": { "userIds": ["…"], "emails": ["…"] }, "noOtherAccountsAttested": true } ] }
```
Verification: custodian signature over the registry; no key or id appears in two roles; each key appears once; `registryVersion` ≥ the highest version recorded in `split_recovery_actions` (prevents rollback to an older registry).

### 8.3 Serialization, hashing, signatures (S4)

| Item | Rule |
|---|---|
| Canonical JSON | RFC 8785 (JCS) restricted to: objects, arrays, strings, booleans, null and **safe integers** (no fractions, exponents or `-0`). Keys sorted by UTF-16 code units, no whitespace, strings escaped as `JSON.stringify` does. Duplicate keys, non-canonical input and unknown fields are rejected. |
| Timestamps | Strings `YYYY-MM-DDTHH:MM:SSZ` (UTC, no fraction). |
| Domain separation | Every hash and signature is over `UTF-8(context) ‖ 0x00 ‖ canonical bytes`. Contexts: `daily-routine/split-settle/recovery-registry/v1`, `…/recovery-packet/v1`, `…/recovery-packet-submission/v1`, `…/recovery-approval/v1`, `…/reconciliation-report/v1`, `…/recovery-state/v1`. A signature or hash for one context never verifies in another. |
| Hash | SHA-256, lowercase hex. |
| Signature | Ed25519 (`node:crypto`, no dependency), 64-byte signature, **base64url without padding**. |
| Public keys | Raw 32-byte Ed25519 keys, base64url without padding; `keyId = "ed25519:" + hex(SHA-256(raw key))`. |
| Envelope | `{ "alg": "Ed25519", "keyId": "…", "context": "…/v1", "payload": "<base64url canonical bytes>", "signature": "<base64url>" }`. The verifier checks `alg` and `context` against expected values, verifies the signature over the exact payload bytes, then parses them and requires `canonicalize(parse(bytes)) = bytes`. |
| Versioning | `v` inside every payload and `/v1` in every context; the verifier accepts an explicit list of versions; unknown versions are refused. |
| Golden vectors | Fixed test vectors (RFC 8032 test key, sample payloads, expected canonical bytes, hashes and signatures) are committed with the tests. |

### 8.4 Procedure

1. **Lock** (`split-recovery lock --group --operator --reason`): new incident (or attach). No approval needed; the script prints a reminder to inform the reviewer within 24 h.
2. **Plan** (`split-recovery plan --incident --action <apply-kind> …`): reads the locked database in a snapshot and writes `packet.json` with:
   - `incidentId`, group id, database name, environment, `registryVersion`;
   - the current reconciliation report and its `reportHash`;
   - exactly two steps: `1 apply` (all correction entries and/or the cache rebuild — `post-correction`, `repost-missing`, `reverse-duplicate`, `rebuild-cache` — in **one** transaction) and `2 unlock`; a packet may contain only `unlock` when the current report is already clean;
   - for each step the expected **pre-state hash** (context `recovery-state/v1` over `{ ledgerSeq, writeSeq, entry count, L, K, lock }`);
   - the exact entries to append (kind, source, sequence, reverses, postings, edges — no `_id`s) and the cache values;
   - before/after L/K/D vectors;
   - `expectedPostReconciliationHash`: the pure core (§4.1) run over the current state plus the planned changes — it must be clean, otherwise no packet is produced;
   - reason, operator id, script git commit.

   `packetHash` uses context `recovery-packet/v1`. The operator signs a submission (`recovery-packet-submission/v1` over `{ packetHash, incidentId, operatorId }`).
3. **Review** (`split-recovery review packet.json --key <reviewer key file>`, offline): recomputes `packetHash` from the file itself, verifies the operator's submission signature against the registry, prints a plain-language summary (member ids, amounts, entries, before/after balances), and on approval signs:
   ```json
   { "type": "split-recovery-approval", "v": 1, "approvalId": "<32 hex, random>",
     "incidentId": "…", "groupId": "…", "database": "…", "environment": "production",
     "registryVersion": 3, "packetHash": "…", "operatorId": "op:…",
     "steps": [ { "step": 1, "action": "apply" }, { "step": 2, "action": "unlock" } ],
     "expectedPostReconciliationHash": "…", "decision": "approved",
     "reviewerId": "rev:…", "issuedAt": "…", "expiresAt": "…",
     "attestations": { "notGroupMember": true, "noConflictOfInterest": true }, "comments": "…" }
   ```
   `expiresAt − issuedAt ≤ 72 h` (R8).
4. **Execute** (`split-recovery execute --approval approval.json --confirm-db <name> --operator op:…`). Refuses unless all hold:

   | # | Check | Establishes |
   |---|---|---|
   | a | Registry: valid custodian signature against the pinned key; roles disjoint; version not rolled back | Trust anchor |
   | b | Approval envelope: correct `alg`/`context`, valid signature by the reviewer's registry key, canonical payload, supported `v` | Reviewer identity; no modification |
   | c | `decision = "approved"`; `issuedAt ≤ now + 5 min`; `now < expiresAt` (database clock) | Validity |
   | d | `incidentId`, `groupId`, `database`, `environment`, `operatorId`, `registryVersion` match the arguments, the registry and the live database | Bound to this incident and environment |
   | e | Reviewer ≠ operator ≠ custodian (ids and keys) | Separation of roles |
   | f | **Group independence**: no member record of the group (active, former or anonymized) has a `user` in the reviewer's `userIds`; no user whose email is in the reviewer's `emails` is a member; no placeholder email matches | Reviewer not a group member |
   | g | Recomputed packet from the live, locked database has the same `packetHash`; live pre-state hash equals the step's expected pre-state hash | Bound to the exact correction and state |
   | h | `approvalId` unused for this step; `{ incidentId, step }` not recorded | No reuse |

5. **Apply** (step 1), one transaction: recovery gate `{ _id, "financialLock.state": "locked", "financialLock.incidentId": incidentId, writeSeq: expected }` with `$inc writeSeq` (+ `ledgerSeq` for appended entries) → entries via `ledger.service` (kind `correction` with `source { type: "recovery", id: actionId, version: 1 }`, or `expense` for `repost-missing`) and/or cache rebuild → append-only `SplitRecoveryAction` record → activity `balances_corrected` (public reference only).
6. **Reconcile** in a snapshot: the report must be clean **and** its hash must equal `expectedPostReconciliationHash`; it is stored as a `pre_unlock` report (S7). Otherwise the group stays locked and a new packet is needed.
7. **Unlock** (step 2), one transaction: recovery gate as above plus `lastReconciled.reportHash = expectedPostReconciliationHash` and `lastReconciled.sequence = ledgerSeq` → `SplitRecoveryAction` → activity `group_unlocked`.

**Idempotency and interruption.** Each step is one transaction keyed by the unique `{ incidentId, step }`. A re-run detects completed steps, verifies their stored records against the packet and continues with the next step, whose pre-state hash the packet predicted. A second execution of a completed step is refused by the index and by the changed state hash.

**Audit.** `SplitRecoveryAction` stores: `incidentId`, `step`, `action`, group, `operator { type: "operator", id }`, `environment`, `registryVersion`, `registryHash`, `packetHash`, operator submission envelope, approval envelope and `approvalId`, before/after vectors, `ledgerEntryIds`, report ids and hashes, script commit, `createdAt`. `split-recovery verify --incident` re-verifies every signature and hash later.

**Non-production** (`SPLIT_ENV ≠ production` and a local host): approvals are not required; records say `environment: "non-production"` and `approval: null`; everything else is identical.

**No application-admin override.** There are no HTTP routes for any recovery action; the application `admin` role has no Split & Settle privileges; a route-enumeration test enforces both.

**Limitations (stated honestly).** Group independence can only be checked against the accounts the reviewer discloses; an undisclosed account is covered by the signed attestation only. The controls assume the three roles really are three independent people (R3).

---

## 9. Frontend (mobile first)

### 9.1 Group page
Tabs **Expenses · Balances · Members** (segmented, horizontally scrollable on 375 px). No bottom bar (P10).

### 9.2 Balances tab
1. **Your position** — "You are owed ₹1,250.00" / "You owe ₹450.00" / "All settled up" (emerald / amber / slate + arrow icon + text; tabular numerals) with a reconciliation chip: "✓ Verified" / "Checking…" / "Under review".
2. **Where everyone stands** — label "From recorded expenses". One row per member: name, sentence ("owes ₹450.00", "is owed ₹900.00"), small SVG diverging bar. Former members in a collapsed group.
3. **Suggested payments** — dashed card, heading "Suggested payments", subtitle "A plan to settle up with as few payments as possible. No money has moved and nothing is recorded." Rows "Sam → Priya ₹300.00". No action buttons in Phase 4.
4. **Pairwise balance breakdown** — behind a toggle, explanation: "How the recorded expenses net out between each pair of people. These are not separate debts or payments; suggested payments combine them." Rows involving former members are tagged "left the group".
5. **Recorded payments** — one muted line: "Payments you record will appear here." (Phase 5 replaces it.)

### 9.3 Member balance sheet
Balance sentence, that member's pairwise rows, ledger history with running balance (infinite scroll), former-member badge.

### 9.4 Locked and unverified states (R6, R7, S6)
- No amounts anywhere: balances, rows, suggestions, history figures and the header show "Balances are being verified". Expense rows and the expense detail sheet show description, category, date, payer and participant names, with "Amount hidden while balances are checked" in place of every figure; itemized items show labels only; receipts show "Receipts are hidden while balances are checked" and are not fetched.
- Banner (P5): "Balances are being checked. Adding, editing or deleting expenses, leaving and removing members are paused. You can still view everything, rename the group, manage invites and transfer ownership." + "Under review since 8 Dec · Reference R-7KQ2-M9XD".
- **Previously loaded state:** any response for the group with `balanceStatus ≠ "verified"` or `financialLock.locked`, and any `423 GROUP_LOCKED`, removes all cached balance, member-detail and group-list queries for that group (`queryClient.removeQueries`) and refetches. Components render a figure only when its own response says `balanceStatus: "verified"`; there is no fallback to earlier data. Logic lives in a pure helper (`lib/balances.js`) with unit tests.
- Former members see only their own card and history.
- Everything stays behind `VITE_SPLIT_SETTLE_ENABLED`; the client performs no money arithmetic.

---

## 10. Testing strategy

New files: `test/split/balances.test.js`, `reconciliation.test.js`, `leases.test.js`, `recovery.test.js`, `recoveryCrypto.test.js`, `redaction.test.js`; extensions to `properties.test.js`, `engine.test.js`, `twoInstances.test.js`; client `lib/balances.test.js`. Scripts `test:split-balances` and `test:split-recovery` join `npm test`; `bench:split-ledger` is separate. No new dependencies.

| Area | Tests and the invariant each proves |
|---|---|
| Simplify (properties, seeded, 5,000 cases) | Flows of the output = input balances, BigInt (I3) · count ≤ n − 1 · all amounts > 0, from ≠ to · count ≤ loop-only · count ≥ brute-force optimum (n ≤ 10) · exact pairs taken · input permutations give byte-identical output (I7) · Σ ≠ 0 rejected · only safe integers (I4/I5) |
| Pairwise netting | Per member Σ in − Σ out = balance (I2) · at most one direction per pair · no zero rows |
| Named examples | SIM-1, WE-1 … WE-5 |
| Balances (integration) | All five split methods, multiple payers, positive/negative/zero, ≥ 3 creditors and debtors, one-paisa boundaries, edits/deletes/restores, former and removed members, app admin 404, Σ balances = 0 (I1) |
| Verified responses | Every balance-bearing route and replay is sequence-bounded and cache-verified; drift → `unverified`, null figures, lock (I8, I9) |
| Redaction (S6) | Locked group: route enumeration over every Split & Settle route × access level (active, former) × replay — no non-null balance-type figure; `423` bodies carry no amounts; groups list redacted; no response contains `INC-`, the database name, reviewer data or findings (S5) |
| Expense redaction (Q1) | For all five split methods and multiple payers, while locked: list, detail, revisions, create/edit/delete/restore replays and conflict details contain no non-null financial field at any depth (recursive scan of `*Minor`, `bps`, `shareUnits`, `details`, receipts); non-financial fields are unchanged; stored documents are byte-identical before and after; receipt download → `423` with no bytes; preview → `423`; after unlock the same requests return the full figures again |
| Client cached data | Pure-function tests: a locked or unverified response purges cached balances, expense lists, expense details, revisions and receipt object URLs of the group; render helpers return no figure for a locked group even if older cached data holds one |
| Reconciliation | Every check R01–R16 triggered by raw-driver corruption: gaps, extra entries beyond `ledgerSeq`, duplicate postings, malformed entries, edge mismatches, broken reversals, stale live entries, document tampering, offsetting cache errors (+100/−100), tampered checkpoint, tampered entry before a checkpoint · `cache_drift` only when R13 alone fails (P6) · R15 never locks (R5) · snapshot test inserts entries between reads → no false positive |
| Checkpoints (S1) | Created only by a clean run at the exact `ledgerSeq` and `reportHash`; a write between snapshot and record → no checkpoint, no report; every checkpoint re-verified from sequence 1 |
| Leases (S2) | Two workers, one lease · paused worker loses its lease → its report, checkpoint, `lastReconciled` and lock writes all abort · fence strictly increases · expiry by database clock · renewal failure stops the run |
| Write path (R1) | Each check fails on its corruption and locks · rollback leaves nothing · Phase 1–3 suites unchanged |
| Concurrency (two processes) | Parallel writes on both instances while both workers run → no false lock, no double lock, final clean · lock racing writes → 423 or committed, never partial |
| Recovery | Each action dry-run → review → execute → clean → unlock · crash between steps → resume · duplicate step refused · append-only records |
| Recovery crypto (S3, S4) | Golden vectors · tampered packet / approval / registry · wrong context (domain separation) · unknown version · non-canonical payload · duplicate keys · wrong key · expired · issued in the future · approval for another incident / group / database / environment · reused `approvalId` · reviewer = operator / custodian · reviewer is a member by user id, by email, by placeholder email, as a former member · registry rollback · empty pin → production refuses everything except reconcile, probe and lock |
| Unauthorized recovery | No route can lock/unlock/correct; app admin gets 404; former members 403 |
| Randomized simulation | 500 seeded operations (all methods, multiple payers, edits, deletes, restores, members leaving at zero); every 25 operations: API = independent BigInt reference (own two-pointer, loop and exact pass) = `reconcileModel` = existing test reconciler |
| Scale | 50 members, 5,000 expenses: balances p95 < 300 ms locally; full reconciliation of 100,000 entries within the snapshot window; benchmark table re-run at the gate |
| Client | `lib/balances.js` sentences, aria labels, redaction and cache-purge decisions; manual 375–1440 px checklist |

**Mapping to the ten required invariants.** I1 R03/R11 + tests · I2 §2.2 proof + netting tests · I3 §2.3 proof + properties · I4/I5 money checker + safe-integer guards · I6 no division after posting · I7 total orders + permutation tests · I8 L computed, K only compared · I9 lock + log + stored report, tested for every check · I10 one transaction per write, lock, fenced result and recovery step, with failure-injection tests.

---

## 11. Files

**New (server):** `services/split/engine/simplify.js`, `services/split/reconciliation.service.js`, `services/split/reconciliation.scheduler.js`, `services/split/leases.js`, `services/split/redaction.js`, `models/split/SplitReconciliationReport.js`, `SplitLedgerCheckpoint.js`, `SplitJobLease.js`, `SplitRecoveryAction.js`, `routes/split/balance.routes.js`, `controllers/split/balance.controller.js`, `scripts/split-reconcile.js`, `scripts/split-recovery/{cli.js, trust.js, canonical.js, crypto.js, registry.js, packet.js, approval.js, steps.js}`, `scripts/bench-split-ledger.js`, tests listed in §10.

**Modified (server):** `engine/index.js`, `engine/README.md`, `ledger.service.js` (checks, bounded verified `balancesView`, recovery append), `balance.service.js` (verified balances, pairwise, suggestions, member detail, failure classification), `lock.service.js` (incident ids, public reference, `attachIncident`, operator identity, unlock for scripts only), `groupGate.js` (recovery option), `financialGuards.js` (failure classification), `access.service.js` and `middleware/split/groupAccess.js` (redaction, replays), `controllers/split/expense.controller.js` / `group.controller.js` (redaction), `models/split/SplitGroup.js` (lock fields, `lastReconciled`), `models/split/SplitActivity.js` (`lock_incident_attached`), `routes/split.routes.js`, `server.js` (start the worker behind the flag), `scripts/check-money-code.js`, `package.json` (scripts only), `test/split/properties.test.js`, `engine.test.js`, `twoInstances.test.js`.

**Modified (client):** `pages/SplitGroupPage.jsx`, `components/GroupStatusBanner.jsx`, `api/split.api.js`, `hooks/useSplitExpenses.js`, `hooks/useSplitGroups.js`; new `hooks/useSplitBalances.js`, `lib/balances.js` (+ test), balance components.

**Not touched:** Notes, `expense.service.js` business logic, dependencies, environment files.

---

## 12. Database models and indexes

| Collection | Fields | Indexes |
|---|---|---|
| `split_groups` (changed) | `financialLock` (§6.3); `lastReconciled { sequence, reportHash, reportId, at }`; existing `lastReconciledSeq/At` kept in sync for compatibility | add `{ status: 1, "lastReconciled.at": 1 }` (worker selection) |
| `split_reconciliation_reports` (new, append-only) | `group, purpose: failure \| checkpoint \| pre_unlock, sequence, writeSeq, reportHash, report (canonical body), incidentId \| null, publicRef \| null, worker { owner, fence } \| null, recoveryActionId \| null, createdAt` | unique `{ group: 1, sequence: 1, purpose: 1, reportHash: 1 }` · `{ group: 1, createdAt: -1 }` · `{ incidentId: 1 }` sparse · `{ publicRef: 1 }` sparse |
| `split_ledger_checkpoints` (new, append-only) | `group, sequence, entryCount, balances[], balancesHash, reportId, reportHash, createdAt` | unique `{ group: 1, sequence: 1 }` (also serves "latest before") |
| `split_job_leases` (new) | `_id, owner, fence, expiresAt, acquiredAt, renewedAt` | `_id` only; no TTL |
| `split_recovery_actions` (new, append-only) | §8.4 audit fields | unique `{ incidentId: 1, step: 1 }` · unique `{ "approval.approvalId": 1, step: 1 }` partial on `approval.approvalId` existing · `{ group: 1, createdAt: -1 }` · `{ registryVersion: -1 }` |
| `split_ledger_entries`, `split_expenses`, other collections | unchanged | unchanged |
| `split_activities` | enum adds `lock_incident_attached`; summaries carry `publicRef` only | unchanged |

Append-only collections use the existing Split immutability guard (`models/split/immutable.js`).

---

## 13. Implementation sequence and effort (one developer)

| Step | Work | Days |
|---|---|---|
| 4.0 | Documentation already updated with this plan; re-check before coding | 0.5 |
| 4.1 | `simplify` + pairwise netting, properties, named examples, money checker | 1.5 |
| 4.2 | Verified, sequence-bounded balances everywhere; redaction (balances and, per Q1, recorded expenses and receipts); locks with incident ids, public reference, `attachIncident`, operator identity; failure classification; endpoints | 4.5 |
| 4.3 | Reconciliation pure core + snapshot loader, checks R01–R16, reports | 3 |
| 4.4 | Checkpoints and write-path checks; benchmark script and results | 2 |
| 4.5 | Lease worker with fencing, probe, scheduling | 2 |
| 4.6 | Recovery CLI: canonical JSON, crypto, registry, packets, approvals, steps, verify; runbook in the module README | 5 |
| 4.7 | Test suites (reconciliation, leases, recovery, crypto, redaction, two processes, simulation, scale) | 3 |
| 4.8 | Frontend: tabs, balances, sheets, banner, expense/receipt redaction, cache purge | 4.5 |
| 4.9 | Viewport pass, full `npm test`, benchmark at the gate, docs touch-up | 1 |

Total ≈ **27 working days (about 5.5 weeks)**; Q1 (strict R7) added about 1.5 days. The four-week estimate grew by about six days because of the safeguards (fenced leases, checkpoints, signed registry and operator submissions, redaction across all surfaces).

Exit criteria: all Phase 1–4 suites green; reconciliation clean in every scenario; recovery and crypto suites green; redaction route test green; benchmark recorded; viewport checklist done; Notes untouched.
