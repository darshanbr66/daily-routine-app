# Split & Settle — Backend Architecture

**Status:** Revision 4 — final (D1–D10, C1–C14, F1–F4) · **Runtime:** Node.js + Express 5 (CommonJS) · Mongoose 9 · MongoDB replica set
**Related:** [Financial rules](split-settle-financial-rules.md) · [Database design](split-settle-database-design.md) · [API specification](split-settle-api-specification.md) · [Security](split-settle-security-architecture.md)

---

## 1. Fit with the existing server

The existing server (inspected):

```
server/src/
  app.js            helmet, CORS (CLIENT_URL, credentials), JSON 100 KB (640 KB for note writes),
                    cookie-parser, compression, morgan, /api/v1 router, 404, global error handler
  routes/index.js   mounts feature routers
  routes → controllers → services → repositories → models
  middleware/       authenticate (JWT + active-account check), upload (multer memory)
  config/           db, gridfs, mail
```

Split & Settle keeps the same layering in `split/` sub-folders of each layer.

Patterns deliberately **not** copied:

| Existing pattern | Problem for finance | Split & Settle instead |
|---|---|---|
| Controllers map every error to 500/404 with `error.message` (`task.controller.js`) | Hides validation errors, leaks internals | `asyncHandler` + typed `SplitError` + module error middleware |
| Services spread `req.body` into models | Mass assignment | Explicit whitelisted DTOs |
| `runAtomic` falls back to non-atomic writes on standalone MongoDB | Unacceptable for money | `runFinanceTransaction` refuses (503) |
| Global error handler returns only `{ success, message }` | Clients need codes and details | Module error middleware `{ success, code, message, details }` |

---

## 2. Folder layout (planned)

```
server/src/
  routes/split.routes.js              # /api/v1/split (mounted only when SPLIT_SETTLE_ENABLED=true)
  routes/split/*.routes.js            # groups, members, invites, expenses, personal, settlements,
                                      # balances, activity, notifications, reports, dashboard, preferences
  controllers/split/
  services/split/
    engine/                           # PURE: money, currencies, allocate, splitMethods, netting, simplify, validate
    transaction.js                    # runFinanceTransaction
    groupGate.js                      # conditional group update: status, lock, writeSeq/ledgerSeq
    idempotency.service.js            # in-transaction key insert, fingerprint, replay
    ledger.service.js                 # ONLY writer of ledger entries and balance cache
    outbox.service.js  outbox.worker.js
    group.service.js  member.service.js  invite.service.js  access.service.js
    expense.service.js  personalExpense.service.js  dispute.service.js
    settlement.service.js  balance.service.js
    activity.service.js  notification.service.js
    report.service.js  dashboard.service.js  preferences.service.js
    receipt.service.js  imageMetadata.js        # EXIF/metadata stripping (pure JS)
    sanitizers/index.js                          # registry: jpeg, png, webp (v1); future types plug in here (ADR-018)
    reminder.service.js                          # manual + scheduled reminders, invite emails
    reconciliation.service.js  anonymization.service.js  accountDeletion.service.js   # blockers + resolution links (C3)
    ownership.service.js                         # transfer ownership (blocker B3)
  repositories/split/
  models/split/
  middleware/split/
    loadGroupAccess.js                # active member | former member (read-only) | 404
    requireActiveMember.js  requireGroupRole.js  requireIdempotencyKey.js
    splitErrorHandler.js
  utils/split/ SplitError.js  asyncHandler.js
server/scripts/
  split-reconcile.js
  split-recovery/                     # lock, unlock, rebuild-cache, post-correction, repost-missing, reverse-duplicate,
                                      # each: dry-run → review packet → --execute --approval
                                      # production: disabled while RECOVERY_REVIEWERS is empty (F2)
  split-purge-deleted-groups.js
  check-money-code.js
server/test/split/
  engine.test.js  split.suite.js  concurrency.test.js  recovery.test.js  imageMetadata.test.js  anonymization.test.js
docker-compose.yml                    # currently empty → local single-node replica set (Phase 1)
```

Edits to existing files (all backward compatible):
1. `routes/index.js` — mount `/split` (behind the flag).
2. `config/gridfs.js` — bucket name parameter (default unchanged).
3. `models/immutable.js` — `purgeKey` option (default `"note"`).
4. `server.js` — start the outbox worker when the flag is on (one line; the worker is a no-op otherwise).
5. `server/package.json` — test scripts only. *(Phase 4: `server.js` starts the reconciliation worker instead of an outbox worker; the outbox follows in Phase 6.)* **No new runtime dependencies** (`pdf-lib` declined, F1).
6. `docker-compose.yml` — local replica set.

Notes/Shares code and tests are not modified.

---

## 3. Layer responsibilities

```mermaid
flowchart TD
  R[Route: authenticate · rate limit · loadGroupAccess · requireIdempotencyKey] --> C[Controller: params + DTO whitelist]
  C --> S[Service: permission rules · orchestration]
  S --> T[runFinanceTransaction]
  T --> G[groupGate: status + lock + writeSeq]
  T --> I[idempotency: insert key]
  T --> E[Engine: pure math + validation]
  T --> L[Ledger service: entries + invariants + cache]
  T --> Rep[Repositories with session]
  T --> O[Outbox records]
  Rep --> M[(MongoDB replica set)]
  W[Outbox worker on every instance] -->|lease| M
  W --> N[Notifications / email / scheduled reconcile]
```

| Layer | May | May not |
|---|---|---|
| Engine | compute, validate, throw `SplitError` | touch DB, clock, env, floats |
| Service | call engine/repositories/ledger inside a transaction; check permissions | send emails or notifications directly |
| Ledger service | append entries; `$inc` cache; assert invariants | run outside a transaction; update/delete entries |
| Repository | queries with the passed `session` | business rules |
| Controller | request ↔ DTO ↔ response | business rules |

---

## 4. Concurrency model (multi-instance safe)

**No correctness property depends on process memory.** Render or any host may run several instances; each request may land anywhere.

| Mechanism | Where | Guarantees |
|---|---|---|
| MongoDB transaction per financial operation (majority write, snapshot read) | `runFinanceTransaction` | All-or-nothing: entity, ledger, cache, idempotency key, audit, outbox |
| Group gate: `findOneAndUpdate({ _id, status: "active", "financialLock.state": "unlocked" }, { $inc: { writeSeq: 1, ledgerSeq: n } })` as the first write | `groupGate.js` | Concurrent operations on one group write the same document → write conflict → one aborts and the driver retries it after the other commits. Effectively a database-level per-group lock that works across instances. Also enforces locks and archive status atomically. |
| Unique `{ group, sequence }` on ledger entries | index | Two entries can never share a position, even if a bug bypassed the gate |
| Optimistic `version` on expenses | conditional update | Stale edits → 409 |
| Status-conditional settlement transitions | conditional update | Double confirm impossible |
| Idempotency key inserted in the transaction | `idempotency.service.js` | Retries/replays never double-apply |
| Leave/remove: Σ postings computed inside the transaction + cache comparison | `member.service.js` | No leaving with debt, even under races |

Why the gate goes first: placing the contended write at the start makes conflicting transactions abort early (cheap retries) and guarantees every later read in the transaction sees a state no concurrent writer can change before commit.

Retry policy: `connection.transaction()` retries `TransientTransactionError` and `UnknownTransactionCommitResult`. We cap total time at ~5 s; then `503 TRY_AGAIN` (the client retries with the same idempotency key).

An optional in-process per-group queue could reduce conflict retries on a single instance, but it is **not** planned; if ever added it would be a performance optimization only.

---

## 5. Transaction helper and idempotency

```js
// services/split/transaction.js
async function runFinanceTransaction({ user, idempotencyKey, operation, fingerprint }, work) {
  if (!(await supportsTransactions())) throw new SplitError(503, "TRANSACTIONS_UNAVAILABLE", "...");
  try {
    return await withDeadline(5000, () => mongoose.connection.transaction(async (session) => {
      await idempotency.insert({ _id: hash128(user + ":" + idempotencyKey), f: hash128(fingerprint) }, session); // dup _id → throws
      const result = await work(session);              // gate, engine, ledger, audit, outbox
      await idempotency.setResult(user, idempotencyKey, result.ref, session);
      return result;
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } }));
  } catch (err) {
    if (isDuplicateKey(err, "split_idempotency_keys")) return idempotency.replay(user, idempotencyKey, fingerprint);
    throw err;
  }
}
```
- `replay` → same fingerprint: return the **current** state of the referenced resource with `200` and header `Idempotent-Replayed: true`; different fingerprint: `422 IDEMPOTENCY_KEY_REUSED`.
- The callback has no external side effects; notifications/emails go to the outbox.
- `supportsTransactions` is a module-local copy of the detection used by `noteHistory.service.js` (Notes code is not imported or changed). `NOTE_TRANSACTIONS=off` does not affect finance.

---

## 6. Key workflows

### 6.1 Create group expense

```mermaid
sequenceDiagram
  participant UI
  participant API
  participant TX as runFinanceTransaction
  participant DB as MongoDB
  UI->>API: POST /split/groups/:id/expenses  (Idempotency-Key: k)
  API->>API: authenticate · loadGroupAccess(active) · validate DTO · engine compute · compare clientShares
  API->>TX: run(k, fingerprint)
  TX->>DB: insert idempotency key (user,k)
  TX->>DB: groupGate: {_id, active, unlocked} $inc writeSeq, ledgerSeq
  TX->>DB: probable-duplicate check (unless confirmDuplicate)
  TX->>DB: insert expense v1 + revision v1
  TX->>DB: insert ledger entry (sequence = new ledgerSeq) · $inc members.balanceMinor
  TX->>DB: assert Σ cache = 0 · insert activity · insert outbox(notify)
  TX->>DB: set idempotency result · COMMIT
  API-->>UI: 201 expense + balances
  Note over DB: outbox worker (any instance) sends notifications later
```

### 6.2 Edit / delete / restore
Permission: any active member (`can.editExpense`, ADR-024 — no creator/owner/admin privilege; supersedes decision 7). Conditional update on `version`; reversal (+ new) entry; balance `$inc` by difference; revision with optional `reason`; activity; outbox.

### 6.3 Settlement lifecycle
Authorization is a single comparison against stored fields (financial rules §7.3): confirm/reject → caller's member = `confirmerMember`; cancel → caller matches the kind's canceller rule; nothing is inferred from roles.
- **Record payment / record or request waiver / request reversal** → validate parties and limits → `pending` (+ transition with `actorCapacity`, activity, outbox notification to the confirmer). With `confirmNow: true` and caller = confirmer, the same transaction performs the confirm step.
- **Confirm** → gate (+1 ledgerSeq) → `findOneAndUpdate({ _id, status: "pending", confirmerMember: me })` → limit re-check (SL-6) → ledger entry (`settlement` or `settlement_reversal`) → transition → activity → outbox.
- **Reject** (confirmer, reason) / **Cancel** (authorized canceller, reason) → conditional update → transition → activity → outbox. No ledger interaction.
- **Remind** → conditional `$inc reminders.count` with the rate limits in the filter (`count < 10`, `lastSentAt < now − 24h`) → activity → outbox (`notify`, plus `email` only if the confirmer's `email.reminders` preference is on at send time). Never changes status. Placeholder confirmers → `409 CONFIRMER_NOT_REGISTERED`.
- **Automatic reminders** → on record, the transaction enqueues three `settlement_reminder` outbox jobs (`runAt` +3, +7, +30 days). The handler re-reads the settlement and acts only if still `pending`; it always creates the in-app notification and sends email only if the confirmer's `email.reminders` preference is on at send time; it never changes state. No job ever confirms, cancels or expires a settlement.

### 6.4 Leave / remove member
In one transaction: gate; aggregate the member's Σ postings with the session; compare with the cache (mismatch → lock group, 423); require 0; require no pending settlements; set `status`, `leftAt`, `leftAtSeq = ledgerSeq`; activity.

### 6.5 Former-member read access (decision 2)
`loadGroupAccess` resolves `req.split.access`:
- `active` — full member access per role.
- `former` — member `status` is `left`/`removed`, `user` equals the caller and `anonymized` is false (anonymized members have `user: null` and are excluded explicitly as well). Read-only; data filtered by `access.service.js` (security doc §3.3). All mutating routes use `requireActiveMember`.
- otherwise 404.

### 6.6 Outbox worker
Runs in every instance (`setInterval` 5 s with jitter). Claims one record at a time with a lease via `findOneAndUpdate`; handlers are idempotent (notification upsert keyed by outbox id; email send recorded before marking done — at-least-once, a rare duplicate email is acceptable; notifications are not duplicated). Failure → exponential backoff, `failed` after 8 attempts. Also schedules reconciliation of groups with `ledgerSeq > lastReconciledSeq` (a `reconcile` record is enqueued by financial transactions at most once per group per 10 minutes).

*(Phase 4 correction, P2.)* Scheduled reconciliation does **not** use the outbox. The outbox (including `reconcile` records) is Phase 6 work. Phase 4 adds `reconciliation.scheduler.js`, a separate worker on every instance that claims groups through fenced leases in `split_job_leases` (owner, database-clock expiry, fencing token), started from `server.js` only when `SPLIT_SETTLE_ENABLED=true` and a start-up snapshot-read probe succeeds (phase-4 plan §4.6).

### 6.7 Reconciliation and recovery

*(Phase 4 — approved design in the [phase-4 plan](split-settle-phase-4-plan.md) §4–§8; it supersedes the details below where they differ.)* `reconciliation.service` is a pure core (`reconcileModel`) plus a snapshot-session loader; the same core predicts the outcome of recovery packets. Results are written only through fenced transactions. Recovery scripts live in `server/scripts/split-recovery/` (`cli.js`, `trust.js`, `canonical.js`, `crypto.js`, `registry.js`, `packet.js`, `approval.js`, `steps.js`) and use Ed25519 from `node:crypto` (no new dependency), a custodian-signed registry of operators and reviewers, operator-signed packet submissions and reviewer-signed approvals.
*(Step 4.3 as implemented, and how the conflicts with this paragraph were resolved: phase-4 plan §0.5.)*
*(Step 4.4 as implemented.)* `ledger.append` (still the only writer of entries and the cache) runs four integrity checks inside the caller's `runFinanceTransaction`, after the group gate reserved the sequence numbers and before anything is inserted: A count, B nothing beyond, C checkpoint-relative member sums (latest checkpoint verified with `services/split/checkpoint.js`), then D Σ cache = 0 after the update. A failure of A–C throws an invariant error carrying `integrityLock`; `withLedgerLock` (expense.service) locks the group after the abort and answers `423 GROUP_LOCKED` with the public reference only. The check functions are exported for the tests and `scripts/bench-split-ledger.js`. Checkpoints are created by `reconciliation.service.recordResult` → `createCheckpointIfDue` inside the clean recording's transaction and **only when the caller passes a fence**; there is no route or script that passes one until the Step 4.5 lease worker. `reconciliation.service.reconcileGroup` implements financial rules §11.2–11.3 and returns a structured report. Failure → in its own transaction: set `financialLock` (`lockedBy: "system"`), write activity `group_locked`, log `[split] LEDGER_RECONCILIATION_FAILED` with vectors. Recovery scripts implement financial rules §11.8:
- dry-run is the default and writes the **review packet** + SHA-256 hash;
- `--execute` requires `--incident`, `--confirm-db=<name>` and, in production, `--approval approval.json`;
- before writing, the script recomputes the packet from the live (locked) database and compares hashes, checks the reviewer is listed in `RECOVERY_REVIEWERS` and differs from `--operator`, and checks `decision: "approved"`;
- the ledger entries and the `split_recovery_actions` record (with `packetHash` and review evidence) are written in one transaction;
- production is detected from the target host (not local) or `SPLIT_ENV=production`; `lock` and read-only reconciliation need no approval.

### 6.8 Receipts
Upload → size/type check (HEIC/HEIF rejected, C7) → magic-byte check → type must be in the sanitizer registry (JPEG, PNG, WebP in v1; PDF → `422 UNSUPPORTED_FILE_TYPE`, F1) → **sanitize** with the registered sanitizer → **verify** with its independent verifier → store in GridFS as `pending` → attach with a conditional `$push` on the expense (`status: "active"`, fewer than 5 receipts). Receipts don't affect money, so attaching one does not bump the expense `version` and never causes edit conflicts; an activity record is still written. Pending files older than 24 h are removed by the outbox `receipt_cleanup` job.

### 6.9 Account deletion check and anonymization
- `accountDeletion.service.getBlockers(userId)` implements financial rules §11.9 (B1–B4); exposed as `GET /split/account/deletion-check`. The future account-deletion flow (none exists in the app today) must call it and refuse deletion while blockers exist — this is a contract, documented in the module README, because Split & Settle can't enforce it on code that doesn't exist yet.
- Each blocker returned includes a plain-language explanation and the actions that resolve it (payment, waiver, confirm/reject, cancel/remind, `ownership.service.transfer`, archive) — financial rules §11.10.
- `anonymization.service.anonymizeUser(userId)` re-checks the blockers **inside its transaction** and refuses if any exist. **It has no override parameter; exceptional deletion is not implemented (F3).**
- It writes only whitelisted mutable fields (member identity fields, denormalized user references, invites, preferences, notifications) and one `member_anonymized` activity per group; its repository has no access to the immutable collections or idempotency records.
- No API endpoint performs anonymization in v1.

### 6.10 Preferences and email opt-in
`preferences.service` returns defaults when no document exists (card visible, unmasked, emails off). Email outbox handlers check the recipient's current opt-in at send time (not at enqueue time), so opting out takes effect immediately. In-app notifications are always created.

---

## 7. Errors

`SplitError(status, code, message, details)`; module middleware returns `{ success: false, code, message, details }`.
- 4xx messages are user-safe and specific; 5xx generic, full error logged with `[split]` prefix.
- Duplicate key on idempotency keys → replay; on permanent `idempotencyKey` indexes → replay of the existing resource.
- `423 GROUP_LOCKED` carries `details.reason` in user-safe wording only.

---

## 8. Validation strategy

- No new validation dependency (ADR-007). The engine validates money payloads; small helpers validate text, dates and ids.
- Ids validated with `mongoose.isValidObjectId`; invalid → 404.
- Query values must be strings (Express 5 simple query parser + explicit checks).
- `Idempotency-Key` header: required on every financial mutation, 8–100 chars `[A-Za-z0-9_-]`, else `400 IDEMPOTENCY_KEY_REQUIRED`.

---

## 9. Performance

| Path | Approach |
|---|---|
| Group header and every balance in any response | **Ledger-derived at one sequence `S`, verified against the cache** (ADR-005, phase-4 plan §6.1). The cache is never displayed; it is an integrity check and a write-time fast path only. Any disagreement shows no figure and locks the group. While locked, all amounts are redacted (R7) |
| Pairwise balance breakdown / suggested payments | Ledger edges aggregation up to `S` (truth), netting and simplification in memory (`engine/simplify.js`) |
| Write-path integrity checks | Index-only sequence count + checkpoint-relative member sums (phase-4 plan §5; benchmark at 100 … 100,000 entries). *Step 4.4:* check C's aggregation puts the member filter in its first `$match`, so the existing `{ group, postings.member, sequence }` index serves it and only entries touching those members after the checkpoint are read; measured results in the phase-4 plan §5 (`npm run bench:split-ledger`) |
| Overall balance across groups | Phase 7 (P11) |
| Expense list | Cursor pagination, 20 per page |
| Main dashboard card (visible by default, C4) | `/split/dashboard/summary` — one query over the user's groups + one aggregation for this month; cached by React Query for 60 s |

---

## 10. Observability

Structured `console.error` with `[split]` prefix and codes: `LEDGER_INVARIANT_VIOLATION`, `LEDGER_RECONCILIATION_FAILED`, `CACHE_DRIFT`, `GROUP_LOCKED`, `TXN_RETRIES_EXHAUSTED`, `OUTBOX_FAILED`. No names or amounts in logs except reconciliation reports (server-side only).
