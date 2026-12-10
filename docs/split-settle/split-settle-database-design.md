# Split & Settle — Database Design

**Status:** Revision 4 — final (D1–D10, C1–C14, F1–F4) · **Database:** MongoDB replica set (Atlas in production; local single-node replica set in development and tests) via Mongoose 9
**Related:** [Financial rules](split-settle-financial-rules.md) (normative for amounts, lifecycle, integrity) · [Backend architecture](split-settle-backend-architecture.md)

---

## 1. Principles

1. **Integers only** for money (`*Minor`, `shareUnits`, `bps`), validated with `Number.isSafeInteger`.
2. **The ledger is the source of truth.** `SplitLedgerEntry` defines balances. `members[].balanceMinor` is a derived cache that is rebuilt from the ledger, never the reverse.
3. **Append-only history.** Ledger entries, expense revisions, settlement transitions, activity and recovery actions are immutable (generalized `models/immutable.js`, §6). *Phase 2 implementation:* the guard lives in `models/split/immutable.js` (same rules plus `deleteMany` only as `{ group }` for test/cleanup tooling) so the Notes module's `models/immutable.js` stays unchanged.
4. **No personal data in immutable records.** Immutable documents hold ObjectIds, amounts and user-entered descriptions only — never names or emails — so accounts can be anonymized without rewriting history (financial rules §11.9).
5. **Database-level safeguards.** Unique indexes and conditional updates enforce idempotency, ordering and state transitions on any number of server instances.
6. **Bounded embedding.** Members embedded in the group (≤ 50); unbounded data in its own collections.
7. **Existing collections untouched.** `users` is read only. Notes collections are untouched. Collections prefixed `split_`.

---

## 2. Entity relationship overview

```mermaid
erDiagram
  USER ||--o{ SPLIT_GROUP_MEMBER : "is (placeholder/anonymized: none)"
  SPLIT_GROUP ||--|{ SPLIT_GROUP_MEMBER : embeds
  SPLIT_GROUP ||--o{ SPLIT_EXPENSE : contains
  SPLIT_EXPENSE ||--o{ SPLIT_EXPENSE_REVISION : versions
  SPLIT_GROUP ||--o{ SPLIT_SETTLEMENT : contains
  SPLIT_SETTLEMENT ||--o{ SPLIT_SETTLEMENT_TRANSITION : "state history"
  SPLIT_SETTLEMENT ||--o| SPLIT_SETTLEMENT : "reversal of"
  SPLIT_GROUP ||--o{ SPLIT_LEDGER_ENTRY : "sequence 1..n"
  SPLIT_EXPENSE ||--o{ SPLIT_LEDGER_ENTRY : "posts / reverses"
  SPLIT_SETTLEMENT ||--o| SPLIT_LEDGER_ENTRY : "posted on confirm"
  SPLIT_RECOVERY_ACTION ||--o{ SPLIT_LEDGER_ENTRY : "correction entries"
  SPLIT_GROUP ||--o{ SPLIT_ACTIVITY : logs
  SPLIT_GROUP ||--o{ SPLIT_INVITE : "for placeholders"
  USER ||--o{ SPLIT_IDEMPOTENCY_KEY : sends
  USER ||--o{ SPLIT_NOTIFICATION : receives
  USER ||--o| SPLIT_USER_PREFERENCES : has
  SPLIT_OUTBOX }o--|| SPLIT_GROUP : "side effects of"
  SPLIT_EXPENSE ||--o{ RECEIPT_FILE : "GridFS splitReceipts"
```

---

## 3. Collections

### 3.1 `split_groups` — `SplitGroup`

```js
{
  _id,
  name: String,                  // 1–60
  type: "home" | "trip" | "couple" | "work" | "other" | "direct",
  icon: String, color: String,   // preset keys
  currency: "INR",               // registry key; immutable once ledgerSeq > 0 or any settlement exists
  createdBy: ObjectId<User>,
  settings: {
    simplifyDebts: Boolean,          // default true
    membersCanAddMembers: Boolean    // default true
  },                                  // (no expense-permission setting: every active member may edit any expense, ADR-024)
  members: [{                         // ≤ 50; direct groups exactly 2
    _id,                              // memberId used in all money data
    user: ObjectId<User> | null,      // null = placeholder or anonymized
    displayName: String,              // 1–60; mutable (anonymization rewrites it)
    email: String | null,             // placeholder contact; never used to auto-link
    role: "owner" | "admin" | "member",
    status: "active" | "left" | "removed",
    anonymized: Boolean,              // default false; true → can never be linked
    balanceMinor: Number,             // DERIVED cache of Σ ledger postings
    joinedAt, leftAt: Date | null,
    leftAtSeq: Number | null          // ledgerSeq when the member left (bounds read-only access)
  }],
  ledgerSeq: Number,                  // last ledger sequence; $inc by entries appended
  writeSeq: Number,                   // $inc by every financial operation (CC-3 serialization point)
  lastReconciledSeq: Number, lastReconciledAt: Date,
  financialLock: { state: "unlocked" | "locked", reason, incidentId, lockedAt, lockedBy },
  expenseCount: Number,
  status: "active" | "archived" | "deleted",
  directKey: String | null,           // "<minUserId>:<maxUserId>" for direct groups
  createdAt, updatedAt
}
```

| Index | Purpose |
|---|---|
| `{ "members.user": 1, status: 1, updatedAt: -1 }` | My groups (active and former memberships) |
| `{ directKey: 1 }` unique, partial on string | One direct group per pair |
| `{ "financialLock.state": 1 }` partial on `"locked"` | Operator view of locked groups |
| `{ status: 1, "lastReconciled.at": 1 }` *(Phase 4)* | Reconciliation worker: oldest-verified groups first |

*(Phase 4, approved, not yet implemented — [phase-4 plan](split-settle-phase-4-plan.md) §6.3, §12.)*
```js
financialLock: {
  state, reason: "cache_drift" | "reconciliation_failed" | "ledger_invariant" | "operator",
  incidentId,                       // internal "INC-YYYYMMDD-<8 hex>"; never returned by the API
  publicRef,                        // public "R-XXXX-XXXX"; the only incident reference members see
  lockedAt, lockedBy: "system" | "operator",
  lockedByOperatorId,               // "op:<id>" from the signed recovery registry; never a user id
  relatedIncidents: [{ incidentId, reason, at }]   // ≤ 20, appended by attachIncident
},
lastReconciled: { sequence, reportHash, reportId | null, at }    // fenced write by the worker/scripts
```
`lastReconciledSeq`/`lastReconciledAt` are kept in sync for compatibility. *(Step 4.3: `lastReconciled` and `lastReconciledSeq`/`At` are **verification metadata**, written only by a clean run recorded at exactly that `ledgerSeq`; `reportId` is null unless the clean run stored a report (`checkpoint`/`pre_unlock`, Steps 4.4/4.6). Failed, unavailable, stale, fenced-out and busy runs never change them; failure reports are found through `split_reconciliation_reports`. The balances endpoint reads `lastReconciledSeq` as "verified up to".)* `attachIncident` never changes `reason`, `lockedAt`, `lockedBy` or `publicRef`; lock history is preserved in activity, reconciliation reports and recovery actions.

### 3.2 `split_expenses` — `SplitExpense`

```js
{
  _id,
  scope: "group" | "personal",
  group: ObjectId | null, owner: ObjectId<User> | null,   // owner for personal
  createdBy: ObjectId<User>, createdByMember: ObjectId | null,
  updatedBy: ObjectId<User>,
  description: String,                 // 1–120
  category: String,                    // fixed key list (§3.2.1)
  expenseDate: "YYYY-MM-DD",
  notes: String,                       // ≤ 1000, plain text
  currency: "INR",
  amountMinor: Number,
  payers:  [{ member, user|null, paidMinor }],                // group scope
  splitMethod: "equal" | "exact" | "percentage" | "shares" | "itemized",
  splitInput: {
    participants: [memberId],
    exact:   [{ member, amountMinor }],
    percent: [{ member, bps }],
    shares:  [{ member, shareUnits }],                      // 150 = 1.5 shares
    items:   [{ label, amountMinor, consumers: [{ member, shareUnits }] }],
    adjustments: { taxMinor, serviceMinor, tipMinor, discountMinor }
  },
  shares: [{ member, user|null, shareMinor }],               // engine output
  receipts: [{ fileId, contentType, size, uploadedByMember, uploadedAt }],   // ≤ 5, metadata stripped
  dispute: { flagged: Boolean, byMember, reason, at, resolvedByMember, resolution, resolvedAt },
  status: "active" | "deleted",
  version: Number,                     // optimistic concurrency
  currentLedgerEntry: ObjectId | null,
  idempotencyKey: String,              // from the create request
  createdAt, updatedAt, deletedAt, deletedBy
}
```
`payers[].user` / `shares[].user` are denormalized for cross-group analytics; nulled on anonymization.

| Index | Purpose |
|---|---|
| `{ group: 1, status: 1, expenseDate: -1, _id: -1 }` | Group list (cursor) |
| `{ owner: 1, scope: 1, expenseDate: -1 }` | Personal expenses |
| `{ "shares.user": 1, status: 1, expenseDate: -1 }` | My share analytics |
| `{ group: 1, "shares.member": 1, expenseDate: -1 }`, `{ group: 1, "payers.member": 1 }` | Former-member read-only views |
| `{ createdBy: 1, idempotencyKey: 1 }` unique | Permanent duplicate guard (outlives key TTL) |
| `{ group: 1, amountMinor: 1, expenseDate: 1, createdAt: -1 }` | Probable-duplicate check |

*Phase 3 implementation:* `splitInput` is stored as the engine-validated request input (member ids as strings, keys as in API §3.4); `splitDetails` stores the engine's itemized breakdown (`details.members[]`) shown in the UI; `payers` and `shares` use `member` ObjectIds as above. Model validators re-check Σ payers = Σ shares = `amountMinor` with safe integers.

#### 3.2.1 Categories (v1 keys)
`food, groceries, transport, fuel, rent, utilities, shopping, entertainment, travel, stay, health, education, gifts, household, subscriptions, other`.

### 3.3 `split_expense_revisions` — immutable
```js
{ expense, group, version, action: "created" | "updated" | "deleted" | "restored",
  snapshot: { /* financial + descriptive fields, member ids only, no user ids or names */ },
  actorUser: ObjectId, actorMember: ObjectId | null, reason: String | null, createdAt }
```
Index `{ expense: 1, version: 1 }` unique. *(Phase 3)* Also `actorRole: "owner" | "admin" | "member"` (role at the time of the change, C12). Kept for the audit trail only: since ADR-024 the role grants no expense rights, and the UI does not display it.

### 3.4 `split_settlements` — `SplitSettlement`

```js
{
  _id, group,
  kind: "payment" | "reversal" | "waiver",       // role table: financial rules §7.1
  reverses: ObjectId<SplitSettlement> | null,    // for kind "reversal"
  requestedBy: memberId | null,                  // reversal only: P or R of the original
  // payer = ledger payer (payment: who paid · waiver: debtor · reversal: original receiver R)
  // receiver = ledger receiver (payment: who received · waiver: creditor · reversal: original payer P)
  payer: memberId, payerUser: ObjectId|null,
  receiver: memberId, receiverUser: ObjectId|null,
  amountMinor, currency,
  method: "cash" | "upi" | "bank" | "other",
  reference: String,       // ≤ 60
  note: String,            // ≤ 300
  settledOn: "YYYY-MM-DD",
  status: "pending" | "confirmed" | "rejected" | "cancelled",
  confirmerMember: memberId, confirmerUser: ObjectId | null,   // fixed at creation; the only member who may confirm/reject
  reminders: { count: Number, lastSentAt: Date | null },        // manual + automatic; never changes status
  recordedBy: ObjectId<User>, recordedByMember: ObjectId,
  statusChangedAt: Date,
  allowOverpayment: Boolean,
  ledgerEntry: ObjectId | null,     // set only on confirm
  idempotencyKey: String,
  createdAt, updatedAt
}
```
Only `status`, `statusChangedAt`, `ledgerEntry`, `reminders`, `updatedAt` (and anonymization nulling of `*User`) ever change; status only through status-conditional updates `{ _id, status: "pending" }`. There is no TTL or expiry on pending settlements (C8). Lifecycle: financial rules §7.

| Index | Purpose |
|---|---|
| `{ group: 1, createdAt: -1 }` | Group list |
| `{ confirmerUser: 1, status: 1 }` | My pending confirmations |
| `{ status: 1, createdAt: 1 }` partial on `pending` | Automatic reminder scheduling |
| `{ group: 1, status: 1, payer: 1, receiver: 1 }` | Pending-per-pair checks, leave guard |
| `{ reverses: 1, status: 1 }` | Remaining reversible amount |
| `{ recordedBy: 1, idempotencyKey: 1 }` unique | Permanent duplicate guard |

### 3.5 `split_settlement_transitions` — immutable
```js
{ settlement, group, from: null | "pending", to: "pending" | "confirmed" | "rejected" | "cancelled",
  actorUser, actorMember, actorCapacity: "recorder" | "payer" | "requester" | "confirmer",
  reason: String | null,        // required for rejected and cancelled (3–300 chars)
  ledgerEntry: ObjectId | null, createdAt }
```
Index `{ settlement: 1, createdAt: 1 }`. Exactly one `null → pending` and at most one terminal transition per settlement (unique partial index `{ settlement: 1 }` where `to ≠ "pending"`).

### 3.6 `split_ledger_entries` — immutable

```js
{
  _id, group,
  sequence: Number,
  kind: "expense" | "expense_reversal" | "settlement" | "waiver" | "settlement_reversal" | "correction",
  source: { type: "expense" | "settlement" | "recovery", id, version },
  reverses: ObjectId | null,
  postings: [{ member, deltaMinor }],                // Σ = 0
  edges:    [{ from, to, amountMinor > 0 }],
  currency: "INR",
  actorUser: ObjectId | null,                         // null for recovery (operator recorded in recovery action)
  createdAt
}
```
| Index | Purpose |
|---|---|
| `{ group: 1, sequence: 1 }` unique | Total order; concurrent-write guard |
| `{ "source.type": 1, "source.id": 1, "source.version": 1, kind: 1 }` unique | Each version posted/reversed once |
| `{ group: 1, "postings.member": 1, sequence: 1 }` | Member history; former-member views |

Model-level validators: Σ postings = 0; safe integers; edges > 0 and consistent (N-2); reversal exactly negates its target.

Balance query: `$match {group}` → `$unwind postings` → `$group by member, $sum deltaMinor`. Integer sums are exact (results become 64-bit `long` above int32); the service asserts safe integers on read.

### 3.7 `split_idempotency_keys` — permanent, compact (C13, final)

```js
{
  _id: BinData,        // 16 bytes = first 128 bits of SHA-256(userId + ":" + idempotencyKey)
  f:   BinData,        // 16 bytes = first 128 bits of SHA-256(method + route template + params + canonical JSON body)
  r:   { t: Int32,     // resource type code (1 expense, 2 personal expense, 3 settlement, 4 member, …)
         id: ObjectId, // resource the operation created or changed
         v: Int32,     // resource version / settlement status code after the operation
         s: Int32 }    // HTTP status of the original response
}
```
- **Only the `_id` index** (no secondary indexes, no timestamps — the result ObjectId already carries a creation time).
- **No TTL, never deleted** — not by the group purge, not by anonymization. The record contains no user id, no group id and no request content, so it holds no personal data.
- Size ≈ 75 bytes per document + ≈ 30 bytes of `_id` index → **~100 bytes per financial operation** (1 million operations ≈ 100 MB; 100 000 ≈ 10 MB). This is the "compact record" that bounds storage growth without weakening protection.
- Collision risk: 128-bit hashes — a collision is expected only after ~2⁶⁴ operations; negligible.
- Inserted **inside the same transaction** as the financial write (CC-5). A concurrent request with the same key conflicts on `_id`, aborts and, on retry, finds the committed record → replay (same `f`) or `422 IDEMPOTENCY_KEY_REUSED` (different `f`).
- Defence in depth (CC-10): permanent unique indexes `{createdBy, idempotencyKey}` on expenses and `{recordedBy, idempotencyKey}` on settlements; expense `version`; settlement status conditions.

### 3.8 `split_activities` — immutable
```js
{ group | null, actorUser, actorMember | null,
  action: "group_created" | "group_updated" | "member_added" | "member_removed" | "member_left" |
          "member_linked" | "member_anonymized" | "expense_created" | "expense_updated" |
          "expense_deleted" | "expense_restored" | "expense_flagged" | "expense_flag_resolved" |
          "settlement_recorded" | "settlement_confirmed" | "settlement_rejected" |
          "settlement_cancelled" | "receipt_added" | "receipt_removed" | "group_archived" |
          "group_locked" | "group_unlocked" | "balances_corrected" |
          // added in Phase 2:
          "group_unarchived" | "group_deleted" | "member_role_changed" | "member_renamed" |
          "ownership_transferred" | "invite_created" | "invite_revoked",
  target: { type, id, version },
  summary: { description, amountMinor, fromAmountMinor, changedFields: [String] },   // no names
  involvedMembers: [memberId],
  sequenceAfter: Number | null,          // group.ledgerSeq after the event (for former-member filtering)
  createdAt }
```
Indexes `{ group: 1, createdAt: -1, _id: -1 }`, `{ group: 1, involvedMembers: 1, createdAt: -1 }`.

### 3.9 `split_outbox`
```js
{ _id, type: "notify" | "email" | "reconcile" | "receipt_cleanup" | "settlement_reminder", payload,
  runAt: Date,                // earliest processing time (used for 3/7/30-day reminders)
  status: "pending" | "processing" | "done" | "failed",
  attempts: Number, lockedUntil: Date | null, lastError: String | null,
  createdAt, processedAt }
```
Written inside financial transactions; processed by a worker on any instance using a lease (`findOneAndUpdate({ status: "pending" or expired lease }, { status: "processing", lockedUntil: now+60s, $inc: attempts })`). `done` records TTL 14 days; `failed` after 8 attempts kept for inspection. Index `{ status: 1, runAt: 1, lockedUntil: 1 }`. A `settlement_reminder` job re-checks that the settlement is still pending and only ever sends a reminder — it never changes settlement state.

### 3.10 `split_recovery_actions` — immutable
```js
{ incidentId, group, action: "lock" | "unlock" | "rebuild-cache" | "post-correction" | "repost-missing" | "reverse-duplicate",
  operator: String, reason: String, scriptVersion: String /* git commit */,
  environment: "production" | "non-production",
  reviewerDesignation: String | null,                  // reference to the reviewer's designation record (F2)
  packetHash: String,                                  // SHA-256 of the reviewed dry-run packet
  review: { reviewer: String, decision: "approved", approvedAt: Date, evidenceRef: String } | null,  // required in production except for lock (C11)
  beforeVectors: { ledger, cache, recomputed }, afterVectors: {...},
  ledgerEntryIds: [ObjectId], createdAt }
```
Index `{ group: 1, createdAt: -1 }`, `{ incidentId: 1 }`.

*(Phase 4, approved, supersedes the shape above where they differ — phase-4 plan §8.4, §12.)* Each record is one **step** of an incident (`step: 1` apply, `step: 2` unlock; or a single unlock step) and stores: `incidentId, step, action, group, operator: { type: "operator", id }, environment, registryVersion, registryHash, packetHash, submission` (operator-signed envelope), `approval` (reviewer-signed envelope + `approvalId`, or `null` outside production), `beforeVectors, afterVectors, ledgerEntryIds, reportIds, reportHashes, scriptVersion, createdAt`. Append-only.

| Index | Purpose |
|---|---|
| `{ incidentId: 1, step: 1 }` **unique** | A step is executed at most once; re-runs resume safely |
| `{ "approval.approvalId": 1, step: 1 }` **unique**, partial on `approval.approvalId` existing | An approval can't be reused |
| `{ group: 1, createdAt: -1 }` | Group history |
| `{ registryVersion: -1 }` | Registry rollback check |

### 3.10a `split_reconciliation_reports` — append-only *(Phase 4)*
`{ group, purpose: "failure" | "checkpoint" | "pre_unlock", sequence, writeSeq, reportHash, report /* canonical body: vectors, findings, member ids only */, incidentId | null, publicRef | null, worker: { owner, fence } | null, recoveryActionId | null, createdAt }`.
Indexes: **unique** `{ group: 1, sequence: 1, purpose: 1, reportHash: 1 }`; `{ group: 1, createdAt: -1 }`; `{ incidentId: 1 }` sparse; `{ publicRef: 1 }` sparse. Every stored clean report is tied to its exact ledger `sequence` and `reportHash`; storage is conditional on the group still being at that sequence. *(Step 4.3: the body also carries `inputs`, digests of every record examined, so equal hashes mean equal data and findings; implemented in `models/split/SplitReconciliationReport.js`.)*

### 3.10b `split_ledger_checkpoints` — append-only *(Phase 4)*
`{ group, sequence, entryCount, balances: [{ member, balanceMinor }] (sorted), balancesHash, reportId, reportHash, createdAt }`. Index **unique** `{ group: 1, sequence: 1 }`. Created only with its `checkpoint` report, in one transaction conditional on the group's exact `ledgerSeq`; re-verified against the complete ledger by every full reconciliation.

*(Step 4.4 as implemented — `models/split/SplitLedgerCheckpoint.js`, rules in `services/split/checkpoint.js`.)*
| Field | Rule |
|---|---|
| `group` | ObjectId, required |
| `sequence` | safe integer ≥ 1: the checkpoint covers entries `1..sequence` |
| `entryCount` | must equal `sequence` |
| `balances[]` | `{ member: ObjectId, balanceMinor }` — **non-zero members only** (absent = 0), sorted by member id, each member once, `balanceMinor` a non-zero safe integer; one canonical representation. No names or other personal data |
| `balancesHash` | SHA-256 over `"daily-routine/split-settle/ledger-checkpoint/v1" ‖ 0x00 ‖ canonical { v: 1, group, sequence, entryCount, balances }` (64 hex) |
| `reportId` | the stored `split_reconciliation_reports` row with `purpose: "checkpoint"`, the same group and sequence |
| `reportHash` | equals that report's `reportHash`, which must equal the domain hash of its canonical text; the report body must be a clean result (`result: "clean"`, `lockReason: null`) for the same group, sequence and entry count, and its L vector's non-zero rows must equal `balances` exactly |
| `createdAt` | set by the server; no `updatedAt` |

- **Append-only:** every update, replace and delete through the model is refused (`preventMutation`); `save()` of an existing document is refused. No TTL index, no automatic deletion.
- **Validation runs the same checks as reconciliation and the write path**, including loading the linked report in the caller's session, so a checkpoint can only be stored next to its clean report in the same transaction. A checkpoint whose own hash is right but whose report doesn't match is invalid.
- The hashes are integrity checks against mistakes and casual edits, not signatures: someone able to rewrite the collections consistently could recompute them. That case is caught by the full reconciliation, which always recomputes the ledger from sequence 1 and compares every checkpoint (R16).
- **Indexes used:** `{ group: 1, sequence: 1 }` unique on the checkpoints (latest by sequence); on the ledger, `{ group: 1, sequence: 1 }` (checks A, B) and the existing multikey `{ group: 1, "postings.member": 1, sequence: 1 }` (check C). No new ledger index was needed.

### 3.10c `split_job_leases` *(Phase 4)*
`{ _id: "reconcile:<groupId>", owner: "<host>:<pid>:<random>", fence: Number /* strictly increasing per lease */, expiresAt, acquiredAt, renewedAt }` — `_id` index only, **no TTL** (fences must never reset). All times come from the database clock (`$$NOW`). Every write made by a worker run starts with a fenced update of its lease document inside the same transaction, so a worker that lost its lease can't commit results or group changes.

### 3.11 `split_notifications`
`{ user, type, group, activity, data: { title, amountMinor }, readAt, createdAt }` — index `{ user: 1, readAt: 1, createdAt: -1 }`, TTL 180 days. Not a financial record; deleted on account deletion.

*(Phase 6, as built — `models/split/SplitNotification.js`.)* `{ user, type, group, activity | null, settlement | null, source /* outbox id */, readAt, createdAt }`: no `data.title`/`amountMinor` is stored; the text and any amount are rendered at read time from the activity record and the group's current verification state. Unique `{ source, user }` makes outbox retries idempotent. Outbox records (`models/split/SplitOutbox.js`) also carry `group`, `lockedBy` and, for handler-created jobs, a unique `payload.dedupeKey`; `done` records expire after 14 days.

### 3.12 `split_user_preferences`
```js
{ user (unique),
  dashboardCard: { visible: Boolean /* default true (C4) */, maskAmounts: Boolean /* default false */ },
  email: { settlementConfirmations: Boolean /* default false — opt-in (C14) */, reminders: Boolean /* default false */ },
  defaultCurrency: "INR",
  updatedAt }
```
Kept separate from `User` so the existing user model is not modified. A missing document means the defaults, so existing users see the card without a migration (C4).

### 3.13 `split_invites`
`{ group, member, tokenHash (sha256), createdBy, expiresAt (14 d), acceptedBy, acceptedAt, revokedAt, emailSends: [{ byMember, at }] /* ≤ 3, ≥ 24 h apart */ }` — `{ tokenHash: 1 }` unique; TTL `expiresAt` + 30 d.

### 3.14 Receipts — GridFS bucket `splitReceipts`
Files metadata `{ group | null, owner | null, expense | null, state: "pending" | "attached" | "removed", contentType, size, sanitizer: { name, version, verifiedAt }, uploadedBy, uploadedAt }` — no names. *(Phase 3)* `uploadedBy` (user id) supports the quota and is cleared by anonymization (Phase 6). Only `attached` files referenced by the expense are ever served. The state changes to `attached`/`removed` happen **inside** the attach/remove transaction; GridFS chunk writes and final deletes happen outside it. Accessed through the Split-only helper `services/split/receiptStorage.js` (the Notes helper `config/gridfs.js` is unchanged).

**`split_receipt_quotas`** *(Phase 3)* `{ _id: userId, bytes }` — changed only by `$inc` inside the attach/remove transactions with the filter `bytes ≤ quota − size`, so concurrent uploads serialize on the document and can never exceed 100 MB. **v1 accepts JPEG, PNG and WebP only (F1).** Files are stored only **after** metadata removal has been verified (security doc §6); anything that can't be verified is rejected, never stored. The `sanitizer` field and the sanitizer registry keep the model ready for other formats (e.g. PDF) later without migration. Index on `metadata.state, uploadDate` for orphan cleanup.

---

## 4. Transaction boundaries

Every row is **one** transaction via `runFinanceTransaction` (no fallback). Every one of them starts with the group gate (CC-3):
`SplitGroup.findOneAndUpdate({ _id, status: "active", "financialLock.state": "unlocked" }, { $inc: { ledgerSeq: n, writeSeq: 1 } … })` — `n` = number of ledger entries the operation appends (may be 0). `writeSeq` (a second counter on the group) is incremented by every financial operation, so even operations that append no ledger entry write the group document and conflict with concurrent ones.

| Operation | Written atomically |
|---|---|
| Create expense | idempotency key; group gate; expense v1; revision; ledger entry; balance `$inc`; activity; outbox |
| Edit / delete / restore | idempotency key; group gate; conditional expense update on `version`; revision; reversal (+ new) entry; balance `$inc`; activity; outbox |
| Record settlement | idempotency key; group gate (no ledger seq increment); settlement `pending`; transition; activity; outbox |
| Confirm settlement (any kind) | idempotency key; group gate (+1 seq); conditional `{ status: "pending" }` update with caller = `confirmerMember`; limit re-check; ledger entry; balances; transition; activity; outbox |
| Remind | idempotency key; conditional update of `reminders` (rate limits in the filter); activity; outbox |
| Reject / cancel | idempotency key; group gate; conditional update; transition; activity; outbox |
| Leave / remove member | group gate with `$elemMatch` on the member, plus in-transaction Σ-postings check (CC-8) and no pending settlements; activity |
| Group/member changes (Phase 2) | group gate without the lock filter for non-financial changes (rename, settings, add member, role, invites, ownership transfer, archive) and with it for leave, remove, delete and currency change; the change; activity; idempotency record when a key is given. Every group write increments `writeSeq`, so membership changes are serialized with each other and with financial writes |
| Accept invite | invite consumed (`acceptedAt: null`) and member matched with `{ anonymized: false, user: null }`; member `user` set; denormalized user fields updated; activity |
| Transfer ownership | group gate; conditional update `{ members: { $elemMatch: { _id: from, role: "owner", status: "active" } } }` → new owner (active, registered) becomes `owner`, old owner `admin`; activity |
| Recovery action | group gate (locked state expected); ledger entries; recovery record; activity. *(Phase 4)* The recovery gate filter is `{ _id, "financialLock.state": "locked", "financialLock.incidentId": <incident>, writeSeq: <expected> }`; the unlock step also requires `lastReconciled.reportHash` = the approved expected hash at the current `ledgerSeq` |
| Reconciliation result *(Phase 4)* | fenced lease update; group update conditional on `ledgerSeq = sequence`; report; checkpoint (when due); lock or `attachIncident` on failure |
| Anonymize identity | blocker re-check; all memberships of the user across groups; mutable denormalized fields; invites; preferences; notifications; `member_anonymized` activity per group. Never touches ledger, revisions, transitions, activity history, recovery actions or idempotency records |

Note: operations that append no ledger entry still increment `writeSeq` under the lock filter, so they serialize with financial writes and respect the lock.

---

## 5. Data lifecycle and retention

| Data | Retention |
|---|---|
| Ledger, revisions, transitions, activity, recovery actions, settlements | Life of the group; not deletable via the application |
| Soft-deleted expenses | Kept; restorable |
| Group deletion (zero balances, no pending) | `status: "deleted"`; purged after 30 days by script (only permitted bulk delete, filter `{ group: <id> }`). Idempotency records are not purged. |
| Account deletion | Blocked while blockers B1–B4 exist (financial rules §11.9); then anonymization of mutable member data only; immutable history and idempotency records retained; no exception path in v1 |
| Pending settlements | Never expire (C8) |
| Idempotency keys | **Permanent**, compact, no personal data; never deleted |
| Outbox `done` | 14-day TTL |
| Notifications | 180-day TTL |
| Pending receipt files | Deleted after 24 h if never attached |

---

## 6. Generalizing the immutability guard

`models/immutable.js` hard-codes the purge filter `{ note: <id> }`. Plan: add an options parameter `preventMutation(schema, { purgeKey = "note" } = {})`, so existing Notes callers are unchanged; finance models use `{ purgeKey: "group" }`. The existing "Audit records" tests in `collab.suite.js` must pass unchanged — a Phase 1 gate.

Settlement documents are *not* fully immutable (status changes); they use a narrower guard that allows only the conditional status update path in the settlement repository.

---

## 7. Local development database (decision 10)

`docker-compose.yml` exists but is empty. Phase 1 fills it with a single-node replica set:

```yaml
services:
  mongo:
    image: mongo:7
    command: ["--replSet", "rs0", "--bind_ip_all"]
    ports: ["27017:27017"]
    volumes: ["mongo-data:/data/db"]
    healthcheck:
      test: ["CMD", "mongosh", "--quiet", "--eval",
             "try { rs.status().ok } catch (e) { rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]}).ok }"]
      interval: 5s
      retries: 20
volumes:
  mongo-data:
```
`MONGO_URI=mongodb://localhost:27017/daily-routine?replicaSet=rs0&directConnection=true`. Tests keep using `mongodb-memory-server` in replica-set mode (already in the repo). The production `MONGO_URI` (Atlas) is unaffected.

---

## 8. Capacity notes

- Ledger entries ~0.5–1 KB; transitions and idempotency keys ~0.3 KB.
- Receipts are the storage risk on small Atlas tiers: client compression, 5 MB cap, 5 per expense, per-user quota (security doc §6).
