# Split & Settle — Testing Strategy

**Status:** Revision 4 — final (D1–D10, C1–C14, F1–F4)
**Related:** [Financial rules](split-settle-financial-rules.md) (every rule there has a test here) · [Roadmap](split-settle-development-roadmap.md)

---

## 1. What exists today

| Item | State |
|---|---|
| Server test runner | `node:test` (built in), `npm test` in `server/` |
| HTTP testing | `supertest` (dev dependency) |
| Database | `mongodb-memory-server`, both **standalone** and **single-node replica set** topologies (`test/standalone.test.js`, `test/replset.test.js`) |
| Isolation guard | `test/helpers/isolation.js` removes `MONGO_URI`, refuses non-local DBs, fixes secrets |
| Client tests | None. No Vitest/Jest/Playwright installed. Lint: `oxlint` |

The strategy adds **no new test dependencies** for v1.

---

## 2. Test pyramid

```
            ┌──────────────────────┐
            │ Manual viewport pass │  every UI phase (UI/UX §10)
            ├──────────────────────┤
            │ API integration       │  supertest + replset MongoDB
            │ (~150 tests)          │  + reconciliation after each scenario
            ├──────────────────────┤
            │ Engine unit +         │  pure functions, thousands of
            │ property tests        │  generated cases, < 2 s
            └──────────────────────┘
```

### 2.1 Engine unit tests — `server/test/split/engine.test.js`
- Every worked example in the financial rules (E-1–E-4, X-1, P-1–P-3, S-1–S-4 including fractional shares, I-1–I-3, PY-3, M-1, ST-1, SIM-1) as a named test. If the document changes, these change.
- Minimum-share rule (§3.0, §4): for each method, the boundary just below and at the smallest accepted amount (equal: `participants − 1` / `participants` for 2, 3, 10, 49, 50; payers: `payers − 1` / `payers` for 2, 3, 10); rejected errors carry the exact `details`; a sweep of amounts 1…6000 never returns a 0 share, a missing participant or a `ZERO_*` warning.
- Parser/formatter tables (financial rules §1.3–1.4), including the rejection cases.
- Every validation code in financial rules §8 has at least one test producing it.
- Boundary values: 1 paisa, max amount, 50 members, 100 items, shareUnits 1 / 100 000, bps 1 / 9999.
- Share-unit parsing: `"1.5"` → 150, `"0.01"` → 1, `"1.555"` rejected, `"0"` = not participating.
- Currency registry: formatting/parsing for a disabled test currency with exponent 0 and 3 (proves extensibility without enabling it).

### 2.2 Property-based tests (no library)
A ~30-line seeded PRNG (mulberry32) generates random cases; the seed is printed on failure so failures are reproducible. 5,000 cases per property by default, `SPLIT_PROPERTY_RUNS` to increase.

| Property | Assertion |
|---|---|
| P-1 conservation | Σ allocate(total, w) = total |
| P-2 bounded error | each share ∈ {floor(exact), floor(exact)+1} using BigInt arithmetic |
| P-3/P-5/P-6 | zero weight → 0; equal weights differ ≤ 1; monotonic |
| P-4 order independence | shuffling inputs doesn't change the per-key result |
| P-7 itemized non-negative | all shares ≥ 0, Σ = amount |
| P-8 minimum share | every method, including dedicated tiny-amount cases: either every included participant is in the result with ≥ 1 paisa, or `AMOUNT_TOO_SMALL_FOR_PARTICIPANTS` names exactly the members the independent reference gives 0; split-payment-equally is rejected exactly when amount < payers and otherwise keeps every payer |
| N-1 | Σ net per expense = 0 for any payers/split |
| N-2 | edges consistent with nets |
| Simplify *(Phase 4 — not built in Phase 1)* | preserves balances (BigInt flows); ≤ n−1 transfers; all amounts > 0, from ≠ to; deterministic under input permutation; never more transfers than the loop alone; ≥ brute-force optimum for n ≤ 10; exact pairs taken; Σ ≠ 0 rejected |
| Pairwise netting *(Phase 4)* | per member Σ in − Σ out = balance; one direction per pair; no zero rows |
| Reversal | entry + reversal = zero postings and zero net edges |
| Round-trip | `parseMoney(formatMoney(x)) = x` for all valid x |

### 2.3 Integration tests — `server/test/split/split.suite.js`
Runs on the **replica set** topology only (finance requires transactions); `mongodb-memory-server` already supports this, and developers can also point the suite at the local docker replica set (database design §7) via `SPLIT_TEST_MONGO_URI`, still restricted to local addresses by `assertLocalDatabase`. A separate small standalone test asserts that financial writes return `503 TRANSACTIONS_UNAVAILABLE` there.

Scenario coverage:
- **Groups/members:** create, add registered + placeholder, roles, remove/leave blocked with balance, invite create/accept/expire/reuse/revoke.
- **Expenses:** every split method end to end; multiple payers; edit; delete; restore; revisions; conflict 409; idempotent replay; parallel identical creates (`Promise.all` of 5) → one expense; probable duplicate flow; inactive member rules.
- **Balances:** group and overall; simplified vs pairwise equal nets.
- **Settlements:** every legal transition (pending → confirmed / rejected / cancelled) and every illegal one (→ `409 SETTLEMENT_STATE`); only `confirmerMember` can confirm/reject (owner, admin and recorder refused); `confirmNow` only for the confirmer; pending/rejected/cancelled never create ledger entries or change balances; placeholder receiver stays pending; **no auto-confirmation** (advance a fake clock by a year, run the outbox worker → still pending); reversal settlements; overpayment re-check at confirm; a transition record and activity for every transition.
- **Permissions (ADR-024, supersedes decision 7):** any active member can edit/delete/restore any expense and add/remove its receipts (member A on member B's expense; the creator still can); every member sees the history, which names the actual actor of each step; non-members get 404, former members 403 `READ_ONLY_FORMER_MEMBER`; locked groups 423 for everyone; revisions and activity cannot be updated or deleted (no routes; model guards). `expenses.test.js` "permissions — equal member rights", `receipts.test.js` "access".
- **Former members (decision 2):** can read only records involving them; every write → 403; anonymized → 404.
- **Admins (decision 3):** an app `admin` who is not a member gets 404 on every group route.
- **Idempotency:** replay returns the original — also after advancing the clock 400 days (no expiry, C13); same key with a different body → 422; idempotency record and financial write commit/abort together (inject failure after the key insert → neither exists).
- **Anonymization (decision 4, final clarification 7):** after `anonymizeSplitIdentity`, a scan of every `split_*` collection finds no name/email of the user; checksums of ledger entries, revisions, transitions, activity (except the new `member_anonymized` records), recovery actions and idempotency records are unchanged; reconciliation output identical before and after; the user's old token, a new account with the same email, an invite for the anonymized member and an attempt to re-add/rename the anonymized member all fail to grant any access.
- **Dashboard card (decision 9):** preferences respected (hidden → `{visible:false}` only); summary totals equal the module's own figures.
- **Authorization:** matrix from security doc, 401/403/404 for every route; cross-group id substitution.
- **Atomicity:** inject a failure into the activity insert (test hook) → no expense, no ledger entry, balances unchanged.
- **Immutability:** update/delete attempts on ledger, revisions, settlement transitions, activity and recovery actions throw.
- **Analytics:** report buckets sum to totals; totals equal Σ of listed expenses.
- **Regression gate:** the existing `collab.suite.js` must pass unchanged on both topologies.

### 2.4 Reconciliation as an oracle
`afterEach` in the integration suite calls `reconcileGroup` for every group touched. Any drift between cache, ledger and recompute fails the test — so every scenario implicitly tests balance correctness.

### 2.5 Randomized simulation test
A scripted "month in a flat" simulation: 500 random operations (create/edit/delete/restore expenses; record/confirm/reject/cancel/reverse settlements) across 6 members via the API, with an in-memory reference model built from the engine. After every 25 operations: API balances = reference model = reconciliation. Seeded and reproducible.

---

### 2.6 Concurrency tests — `server/test/split/concurrency.test.js`
Correctness must hold across multiple backend instances (financial rules §12):
- Start **two Express app instances** in the test process, each with **its own Mongoose connection** (separate connection pools) to the same replica set — this models two servers; nothing in process memory is shared between them.
- Fire concurrent operations split across both instances: 20 parallel expense creates in one group; parallel edits of one expense (one wins, others 409); parallel confirm of one settlement from both instances (one ledger entry); leave-group racing an expense that gives the member a balance (either the leave fails or the expense fails, never both succeed); identical `Idempotency-Key` sent to both instances simultaneously (one record).
- After each: ledger sequences contiguous, reconciliation clean.

### 2.7 Integrity and recovery tests — `server/test/split/recovery.test.js`
- Corrupt the cache directly (raw driver write) → reconciliation detects `CACHE_DRIFT`, group locked, writes return 423, reads work; `rebuild-cache` restores; unlock only after clean reconciliation.
- Delete a ledger entry with the raw driver → gap detected → lock; `repost-missing` dry-run shows the right entry; execute → clean.
- Insert a duplicate posting with the raw driver (bypassing unique index by changing version) → detected; `reverse-duplicate` fixes it.
- Every recovery action writes a `split_recovery_actions` record with before/after vectors; recovery records are immutable.
- Interrupted operation: abort a transaction mid-way (test hook throws after the ledger insert) → no partial data; client retry with the same key succeeds once.
- Outbox (Phase 6): a handler that fails twice then succeeds is processed exactly once in effect; two workers never process the same record concurrently (lease).

### 2.7a Phase 4 test plan (approved — [phase-4 plan](split-settle-phase-4-plan.md) §10)
Files: `balances.test.js`, `reconciliation.test.js`, `leases.test.js`, `recovery.test.js`, `recoveryCrypto.test.js`, `redaction.test.js`, plus extensions of `properties.test.js`, `engine.test.js`, `twoInstances.test.js` and the client `lib/balances.test.js`. Highlights:
*(As implemented, Steps 4.5–4.8: also `simulation.test.js`, `scale.test.js` and the client `lib/balanceView.test.js`. Since Step 4.7 the shared helper `test/split/helpers/reconcile.js` runs the production `reconcileGroup` after every scenario as well as the independent oracle, which resolves §2.4.)*
- **Reconciliation:** every check R01–R16 triggered by raw-driver corruption (gaps, entries beyond `ledgerSeq`, duplicates, malformed entries, edge mismatches, broken reversals, stale live entries, document tampering, offsetting cache errors, tampered checkpoints, tampered entries before a checkpoint); `cache_drift` only when the cache check alone fails; `expenseCount` never locks; no false positive when entries are inserted between snapshot reads.
- **Checkpoints:** created only by a clean run at the exact `ledgerSeq` and report hash; re-verified from sequence 1.
  *(Step 4.4 as implemented — `test/split/checkpoints.test.js`, `npm run test:split-checkpoints`, part of `npm test`; helpers in `test/split/helpers/checkpoints.js`. Linkage cases for R16 are also in `reconciliationCore.test.js` and `reconciliation.test.js`.)*
  - Model: valid checkpoint; unique `{ group, sequence }`; no TTL; append-only (update, replace, delete, `save`); every content, hash and report-link violation (altered balances with and without a recomputed hash, wrong `balancesHash`, `entryCount ≠ sequence`, zero/unsafe/fractional/unsorted rows, sequence 0, missing report, report of another group, wrong report hash, failed report, wrong purpose, cross-group copy).
  - Creation: due + fence → report and checkpoint together, verified by the next run, due again after 500 more; under the interval → none; no fence → none (`fence_required`); never from failed, unavailable, fenced-out, stale or altered results; never on a locked group; never unlocks; atomic rollback when storing fails; concurrent recordings → exactly one checkpoint; creation racing expense writes → exact-sequence checkpoint or `stale`, every write commits.
  - Write path: clean writes without and with a checkpoint (create, edit, delete, restore, multiple payers); parallel writes; former member with non-zero history; A gap and extra entry; B entry at and beyond the next sequence; C one-paisa and offsetting drift, drift after a checkpoint, drift with no posting since the checkpoint, unsafe cache, fractional postings that cancel out; checkpoint tampering (balances, hash, deleted report, report of another group, report hash), a checkpoint at/beyond the next sequence, another group's checkpoint copied in; D zero-sum (existing `ledger_invariant`); edit/delete/restore refused; idempotent replay refused again; rollback after the checks passed; an already-locked group keeps its original lock details. Every refusal is checked for no partial state (entries, cache, expense, revision, activity, idempotency) and for a response without internal details.
  - A checkpoint consistent with a tampered earlier entry passes the write path but fails the full reconciliation (R16).
- **Leases:** a worker that lost its lease can't store a report, create a checkpoint, update `lastReconciled` or lock a group; fences strictly increase; expiry uses the database clock.
- **Redaction:** with a locked group, an enumeration over every Split & Settle route, access level and replay finds no non-null balance-type figure, and no response contains an internal incident id, database name, reviewer data or findings.
- **Recovery crypto:** golden vectors (RFC 8032 key); tampered packet/approval/registry; wrong context; unknown version; non-canonical or duplicate-key payloads; wrong key; expired or future-dated approvals; approval for another incident/group/database/environment; reused `approvalId`; reviewer = operator or custodian; reviewer is a group member (by user id, email, placeholder email, former membership); registry rollback; empty trust pin → production refuses everything except reconciliation, probe and `lock`.
- **Simulation:** 500 seeded operations; every 25, API = independent BigInt reference = `reconcileModel` = the Phase 3 test reconciler.
- **Benchmark** (`npm run bench:split-ledger`, outside `npm test`): write-path checks at 100 / 1,000 / 10,000 / 100,000 ledger entries, reporting keys/docs examined and median/p95 latency; recorded at the Phase 4 gate. No integrity check may be removed to meet a target.

### 2.8 Receipt metadata tests — `server/test/split/imageMetadata.test.js`
Fixture JPEG/PNG/WebP files containing GPS coordinates, camera model, XMP and IPTC: after stripping, none of these markers remain (byte scan + parser), images still decode, JPEG orientation preserved via minimal EXIF; corrupted files and HEIC are rejected.

### 2.9 Clarification coverage (C1–C14)

| ID | Tests |
|---|---|
| C1 | Removed and left members get identical responses on every read route; both get 403 on every write; re-added member regains full access with the same member id |
| C2 | Settlement to a placeholder stays pending after a 1-year clock advance and all outbox jobs; Remind returns `409 CONFIRMER_NOT_REGISTERED`; invite email rate limits (1/24 h, 3 total); after the placeholder accepts the invite they can confirm |
| C3 / F3 | `deletion-check` reports each blocker type B1–B4 with explanation and actions; each blocker clears through its documented workflow (payment, waiver, confirm/reject/cancel, ownership transfer/archive); `anonymizeUser` refuses with blockers and has no override; no exceptional-deletion code path exists (static check: no route or script) |
| C4 | No preferences document → card visible and unmasked; hide/mask persisted; hidden → summary returns `{ visible: false }` only |
| C5 | Anonymization leaves descriptions/notes/references byte-identical; UI helper text present (manual check) |
| C6 / F1 | PDFs rejected with `422 UNSUPPORTED_FILE_TYPE` by declared type and by `%PDF` magic bytes (including a PDF renamed `.jpg` with `image/jpeg`); the upload allow-list equals the sanitizer registry keys; nothing is stored for rejected files |
| C7 | HEIC/HEIF (by magic bytes, even with a `.jpg` name) → `422 UNSUPPORTED_IMAGE_FORMAT` with the supported-format message |
| C8 | Pending settlements are unchanged after a 1-year clock advance and every scheduled job; cancel requires reason and an authorized canceller (confirmer, owner, admin, other members → 403); transition + activity recorded |
| C9 | Share units 1 (0.01 share) and 100 000 (1000 shares) accepted; 0.001 rejected |
| C10 | Reversal matrix: R requests → only P can confirm; P requests → only R can confirm; third party/owner/admin cannot request or confirm; partial reversal limits; one pending reversal; reversal of a reversal refused; former party → `MEMBER_INACTIVE`; ledger nets after full reversal equal the state before the original settlement |
| C11 / F2 | With an empty `RECOVERY_REVIEWERS`, production mode refuses every action except reconciliation and `lock`. With a designated reviewer, production mode refuses `--execute` without approval, with reviewer = operator, with an unlisted reviewer, with a mismatched packet hash (state changed after review), with `decision: "rejected"`; `lock` works without approval; the recovery record contains `packetHash` and review evidence |
| C12 | Creator leaves → any active member's edit succeeds (ADR-024), revision records the actor; ex-creator gets 403; former members' amounts still protected (`MEMBER_INACTIVE`) |
| C13 | Same key replayed after a 400-day clock advance, after the group is purged and after the user is anonymized → still deduplicated; `split_idempotency_keys` has only the `_id` index and no TTL; documents contain no user id or plaintext key; record size ≤ 120 bytes |
| F4 | Waiver: creditor forgive with `confirmNow` → confirmed, `waiver` ledger entry; debtor request → pending until creditor confirms; debtor/third party/owner cannot confirm; amount > debt refused at creation and confirmation; full timeline and ledger entry permanent; waivers excluded from "I paid"; reversal of a waiver needs the counterparty |
| Roles | Table-driven test over the role table (financial rules §7.1): for each kind × each member type (ledger payer, ledger receiver, recorder, requester, owner, admin, other member, former member, app admin), assert allowed/denied for create, confirm, reject, cancel, remind, reverse |
| C14 | With email opt-in off: in-app notification created, no email outbox send; opt in → email sent; opting out after enqueue but before processing → no email |

### 2.10 Phase 3 test files
`expenses.test.js` (expenses, ledger, permissions, idempotency incl. CC-11, duplicates, former members, lock/archive, atomicity, randomized simulation, reconciliation helper after every scenario), `receipts.test.js` (pipeline, idempotent upload/removal, limits, quota under concurrency, access), `imageMetadata.test.js` (structural pre-filter with byte-built fixtures), `receiptDecoder.test.js` (ADR-021: valid JPEG/PNG/WebP, metadata stripping, orientation, corrupt pixel data, decompression bombs, ≤ 4000 px output, concurrency slots and queue), `twoInstances.test.js` (two app processes with separate connections to one replica set), `expenses.standalone.test.js` (503). The reconciliation helper is test-only until Phase 4's `reconciliation.service`.

## 3. Client tests

- **Pure modules** (`features/split-settle/lib/*.js`) are tested with `node --test` directly (`npm run test:unit`). *(ADR-011 revised)* There is no client copy of the engine: the client's money/share/percent **parsing and formatting** (`lib/money.js`) are checked by a differential test against the server's `engine/money.js` over a generated corpus of inputs. All split figures come from `POST /preview`.
- **Golden vectors** stay a server-side engine test (`vectors.test.js`).
- **Components:** no component test framework in v1 (would add dependencies). Covered by the manual checklist below. Playwright E2E is a Phase 8 candidate.
- **Settlement UI copy** and the main-dashboard card's hidden/masked states are part of the manual checklist.

---

## 4. Manual test checklists

### 4.1 Per UI phase — viewports
375, 390, 430, 768/820, 1024, 1440 px (UI/UX guidelines §10). Plus one real iOS Safari and one real Android Chrome device for: numeric keyboard, safe area, sheet behaviour, file picker/camera.

### 4.2 Money UX checks
- Type `12.345` → third decimal refused.
- Equal split of ₹100 among 3 shows ₹33.34 / ₹33.33 / ₹33.33.
- Save disabled until remainder is ₹0.00; message explains why.
- Airplane mode during save → retry → one expense.
- Two browsers edit the same expense → conflict dialog.

### 4.3 Accessibility
Keyboard-only flow for add expense and settle up; VoiceOver/TalkBack reading of balance sentences; contrast check of amber/emerald tokens; 200% zoom.

---

## 5. Static guards

A script `server/scripts/check-money-code.js` (run first in `npm run test:split-engine` and therefore in `npm test`) scans every JS/TS file under `server/src` and `client/src` whose path has a folder or file name starting with `split` (so new split folders are picked up automatically) and fails if any engine file in its `REQUIRED_FILES` list was not scanned. A small lexer blanks comments, string contents and regex literals first (template `${…}` expressions are still checked). Forbidden in code: `parseFloat`/`parseInt`, `toFixed`/`toPrecision`/`toExponential` (also as `x["toFixed"]`), any `Math` use except `max/min/abs/sign` (so `Math.round`, `Math["floor"]`, `const { ceil } = Math` and aliases fail), `* 100`/`/ 100` (also `*=`, `/=`, `100n`), decimal or exponent number literals (`0.01`, `1e2`), and truncation tricks (`~~`, `| 0`, `>> 0`, `>>> 0`). Failures list file:line. A line can be allowed only by a real trailing `// money-ok: <reason of ≥ 10 characters>` comment; allowed lines are always printed. `test/split/moneyCheck.test.js` proves the known bypasses are caught, legitimate code is not flagged, and every engine file is scanned. Not detectable statically (review only): `Number(text)` or unary `+text` on user money input, `eval`/`Function`, and computed names assembled at run time.

---

## 6. Commands (planned)

```bash
cd server
npm run test:split-engine     # pure engine + properties (seconds)
npm run test:split            # integration on replica set (~1–2 min)
npm run test:split-concurrency # two app instances, one replica set
npm run test:split-balances   # balances, pairwise breakdown, suggested payments, redaction (Phase 4)
npm run test:split-recovery   # recovery CLI end to end and recovery crypto (Step 4.6; part of npm test)
npm run test:split-checkpoints # checkpoints and write-path integrity checks (Phase 4, Step 4.4; part of npm test)
npm run test:split-leases      # reconciliation leases and the fenced worker (Step 4.5; part of npm test)
npm run test:split-settlements # Phase 5: state machine, authorization, limits, reversals, waivers, flags, locks, R10, trip to zero (part of npm test)
npm run test:split-phase6      # Phase 6: outbox, worker, reminders, emails, invite emails, feeds, notifications, preferences, deletion check, anonymization scan (part of npm test)
npm run test:split-phase7      # Phase 7: overall balances (ADR-026), personal expenses, analytics totals = list, dashboard card (part of npm test)
npm run test:split-simulation  # 500-operation seeded simulation, API = model = reconcileModel = oracle (Step 4.7; part of npm test)
npm run test:split-scale       # 50 members / 5,000 expenses and 100,000-entry reconciliation (Step 4.7; ~8 min, OUTSIDE npm test)
npm run bench:split-ledger    # write-path integrity check benchmark (Phase 4; not part of npm test; --sizes, --reps, --json)
# Phase 3 (implemented): test:split = imageMetadata + expenses + receipts + expenses.standalone;
# test:split-concurrency = twoInstances (two forked app processes). Both run in `npm test`.
npm test                      # everything, including existing suites

cd client
npm run test:unit             # client lib: money differential test vs the server engine, expense form mapping, receipt resize, Phase 2 helpers
npm run lint
```

## 7. Definition of done for any phase

1. All engine and integration tests pass; existing suites pass unchanged.
2. Reconciliation clean in every integration scenario.
3. Viewport checklist completed for new screens.
4. No forbidden-pattern hits.
5. Docs updated where behaviour differs from this plan.
