# Split & Settle — Architecture Decision Records

**Status:** Revision 4 — final. ADR-001 to ADR-017, ADR-019 and ADR-020 *Accepted*; ADR-018 *Declined for v1* (final decisions F1–F4, 2026-12-07). ADR-021 accepted and implemented in Phase 3. ADR-022 and ADR-023 accepted for Phase 4 (2026-12-08), not yet implemented. No ADR is pending.
Format: context → decision → consequences → alternatives considered.

The existing `docs/decisions/` files (`001-feature-architecture.md`, `002-react-query.md`, `003-redux.md`) are empty placeholders; these module ADRs are kept in one file for a solo developer.

---

## ADR-001 — Module lives inside the existing app and layers
**Context.** Layered Express backend; feature-based React frontend.
**Decision.** `split/` sub-folders per backend layer, `client/src/features/split-settle/`, mounted at `/api/v1/split` and `/dashboard/split`, behind feature flags. Reuse auth, user search, uploads, GridFS, mail, UI primitives.
**Consequences.** One deployment and login. A few shared files change in backward-compatible ways (backend doc §2; dashboard card).
**Alternatives.** Separate service (too much ops); flat prefixed files (harder to isolate).

## ADR-002 — Money as integer minor units in `Number`
**Decision.** Integer minor units, `Number.isSafeInteger`, BigInt only for intermediates; no `Decimal128`.
**Consequences.** Simple JSON and exact `$sum`; boundaries must be validated (plus lint script).
**Alternatives.** `Decimal128`, strings, BigInt everywhere — each rejected for conversion risk or lack of aggregation support.

## ADR-003 — Largest-remainder allocation with member-id tie-break
**Decision.** One `allocate()` for all methods and itemized extras; ties by member id ascending.
**Consequences.** Within 1 minor unit of exact; Σ always equals total; reproducible. Tie bias ≤ 1 paisa per expense.
**Alternatives.** Payer absorbs remainder; hash-rotated tie-break; per-share rounding.

## ADR-004 — Finance writes require MongoDB transactions; no fallback
**Decision.** `runFinanceTransaction` refuses with 503 without transaction support. Development and tests use a replica set (decision 10).
**Consequences.** No partial financial writes; developers need the docker replica set.
**Alternatives.** Compensating writes; manual two-phase commit.

## ADR-005 — Append-only ledger is the source of truth; balance cache is derived
**Decision.** Immutable `SplitLedgerEntry` per event (postings + edges); edits are reversal + new entry; a balance cache on the group is updated in the same transaction but is **never authoritative**: disagreements are resolved by rebuilding the cache from the ledger, and the ledger is only ever changed by appending entries (including controlled `correction` entries).
*(Phase 3 review)* Balances shown to users are ledger-derived and cross-checked with the cache on every group read. The read is a snapshot at `ledgerSeq`, so concurrent writes can't cause false alarms. On disagreement no figure is shown and the group locks. The cache is therefore only an integrity check and a fast path for write-time guards, never a displayed value.
**Consequences.** Full audit trail; provable balances; small write amplification. Group reads sum the group's ledger up to `ledgerSeq` (index `{group, sequence}`); the groups list does one aggregation over the viewer's postings. Phase 4 reconciliation checkpoints can bound this later.
**Alternatives.** Compute from expenses only (no change history); mutable balances (drift undetectable).

## ADR-006 — Ledger keyed by member id; placeholders and direct groups
**Decision.** Money data references member ids; placeholders have `user: null`; one-to-one expenses use a hidden two-member direct group.
**Consequences.** Linking/anonymizing changes no money data; single code path.
**Alternatives.** Separate friend-expense model; ledger by user id.

## ADR-007 — No new validation library; engine validates money
**Decision.** Hand-written validators in the engine and small helpers.
**Alternatives.** zod on the server; express-validator (installed, unused).

## ADR-008 — Settlements require explicit confirmation by a designated confirmer; nothing automatic *(revised twice)*
**Context.** Balances must reflect verified payments (decision 8); placeholders may never join (C2); pending items must never expire (C8); reversals need careful roles (C10).
**Decision.** Three kinds — `payment`, `reversal`, `waiver` — and four states — `pending`, `confirmed`, `rejected`, `cancelled`. Each settlement stores a `confirmerMember` at creation: the receiver (payment), the creditor (waiver), or the counterparty of the requester (reversal). Only that member can confirm or reject; only the documented canceller can cancel (with a reason). No timeouts, no proxy or role-based confirmation, no automatic cancellation; time only triggers reminders. Confirmed settlements are corrected by reversal settlements; real refunds are new payments. Every transition is an immutable record.
Debt waivers are approved for v1 (F4) with their own ledger entry kind (`waiver`); roles for every kind are fixed in the role table (financial rules §7.1).
**Consequences.** Balances only contain explicitly agreed movements; authorization is a single field comparison. Payments to placeholders and to unresponsive confirmers can stay pending indefinitely; reminders and invites mitigate.
**Alternatives.** Auto-confirm for receiver-recorded or placeholder settlements (first draft) — rejected; auto-cancel after N days — rejected (C8); admin proxy confirmation — rejected.

## ADR-009 — Hand-built SVG charts
**Decision.** Donut, bar and diverging-bar SVG components; no chart library.
**Alternatives.** Recharts, Chart.js.

## ADR-010 — Receipts in GridFS with strict limits
**Decision.** Bucket `splitReceipts`; client re-encoding; 5 MB, 5 per expense, per-user quota; pending→attached lifecycle. *(Phase 3)* A Split-only GridFS helper (`services/split/receiptStorage.js`) is used so the Notes helper `config/gridfs.js` stays unchanged. Uploads and removals require an `Idempotency-Key`; the quota is a per-user counter changed only inside the attach/remove transaction, so concurrent uploads can't exceed it. Pending-file cleanup runs bounded on each upload plus an operator script until the outbox (Phase 6) exists.
**Alternatives.** Object storage now (premature).

## ADR-011 — Server-side preview; the client never calculates splits *(revised in Phase 3)*
**Decision.** Split previews come from `POST /preview`, which runs the Phase 1 engine on the server (client debounce ≈ 300 ms; 120 requests/min per user). The client contains **no** allocation, rounding, split, payer or netting logic: it only parses typed text into integers (money, share units, basis points) and formats integers for display, and those two functions are verified against the server's implementation by a differential test. Remainders ("₹x left to assign") are shown from the server's validation details. Saving an expense **always recomputes** on the server; preview results are never authoritative and never need to be sent back (`clientShares` stays optional; if sent, any difference is `SPLIT_RECALCULATION_MISMATCH`).
**Consequences.** One implementation of every financial calculation. The live preview needs the network; offline the sheet shows "Calculating…" and saving is disabled.
**Alternatives.** Client ESM copy of the engine verified by golden vectors (the original decision; rejected because it duplicates financial calculations); shared workspace package.

## ADR-012 — Single currency per group; INR first; currency registry *(revised)*
**Decision.** One immutable currency per group; a registry (exponent, symbol, locale, max) drives parsing, formatting and validation; only INR enabled in v1. No FX conversion; aggregations always group by currency.
**Consequences.** New currencies = registry entry + tests. Multi-currency within a group remains out of scope.
**Alternatives.** Per-expense currency with conversion.

## ADR-013 — Server-side image metadata stripping in pure JS *(new)*
**Context.** Decision 5 requires stripping EXIF/GPS. No image library is installed; the project avoids unnecessary (especially native) dependencies.
**Decision.** A small container-level stripper for JPEG (segments), PNG (chunks) and WebP (RIFF chunks) that removes metadata without re-encoding pixels, preserves ICC profiles and JPEG orientation (re-inserted as a minimal EXIF segment), and verifies the result; fail closed. HEIC/HEIF rejected. Client-side canvas re-encoding remains the first layer.
**Consequences.** No dependency; ~200–300 lines plus a fixture corpus to maintain; **HEIC rejected in v1 (C7)** with a clear supported-formats message; revisit (e.g. with a decoder) after v1.
**Alternatives.** `sharp` (robust, re-encodes, supports HEIC partially, but a native dependency with platform builds); `exiftool` (external binary); trusting client re-encoding only (insufficient).

## ADR-014 — Database-enforced concurrency across instances *(new)*
**Context.** The API may run on several instances; an in-process queue can't coordinate them.
**Decision.** Each financial transaction first performs a conditional write to its group document (status + financial-lock filter, `$inc writeSeq`/`ledgerSeq`). Concurrent operations on a group conflict inside MongoDB and are serialized by abort-and-retry. Backed by unique `{group, sequence}`, optimistic expense versions and status-conditional settlement transitions. No correctness property relies on process memory.
**Consequences.** Works on any number of instances; per-group write throughput is serialized (acceptable for small groups); retries bounded to ~5 s.
**Alternatives.** Distributed lock service (new infrastructure); in-process queue (single instance only); optimistic checks without a gate (harder to reason about multi-document invariants).

## ADR-015 — Permanent, compact idempotency records stored atomically with financial writes *(revised, final)*
**Decision.** Required `Idempotency-Key` header on every financial mutation. The record is inserted in the same transaction as the write and kept **indefinitely**. It is compact and anonymous: `_id` = 128-bit hash of `userId:key`, a 128-bit request fingerprint, and a small result reference — about 100 bytes per operation including its only index. Never deleted (not by group purge or anonymization). Permanent unique indexes on created expenses/settlements, expense versions and status-conditional transitions remain as further layers.
**Consequences.** Retries after crashes, timeouts, unknown commit results — or years later — replay instead of re-applying; same key with different content is rejected. Storage grows ~100 MB per million operations. Records carry no personal data, so retaining them forever doesn't conflict with anonymization.
**Alternatives.** 30-day TTL — rejected (an old retry could re-apply); full records kept forever (~2.5× larger, contain user ids); deleting records on anonymization — unnecessary once records are anonymous.

## ADR-016 — Transactional outbox for side effects *(new)*
**Decision.** Notifications, emails, scheduled reconciliation and cleanup are written as outbox records inside the financial transaction and processed by a lease-based worker running on every instance.
**Consequences.** No side effect without its committed change, none lost after commit; at-least-once delivery (handlers idempotent; a rare duplicate email accepted).
**Alternatives.** Fire-and-forget after commit (lost on crash); a message broker (new infrastructure).

## ADR-017 — Immutable records hold no personal identifiers; anonymization by member record *(new)*
**Context.** Decision 4: preserve history after account deletion while removing identity.
**Decision.** Ledger entries, revisions, transitions, activity and recovery records store ObjectIds, amounts and user-entered descriptions only. Names and emails live on mutable member records and are resolved at read time. Anonymization rewrites the member record and mutable denormalized fields only.
**Consequences.** History never needs rewriting; free text typed by users may still contain names (C5).
**Alternatives.** Copy names into audit records (the Notes module's `actorName` pattern — fine for notes, but would make finance history un-anonymizable without breaking immutability).

## ADR-018 — PDF receipt support *(declined for v1)*
**Context.** C6 required PDF metadata to be removed where safely possible, or the PDF rejected. Safe PDF rewriting needs a new dependency (`pdf-lib` was proposed).
**Decision (F1).** Decline `pdf-lib` and PDF receipts in v1. Accept JPEG, PNG and WebP only; reject PDFs by type and magic bytes with a clear message. Keep a **sanitizer registry** (content type → sanitizer with independent verification), from which the upload allow-list is derived and whose name/version is stored with each file.
**Consequences.** No new runtime dependency; no PDF parsing attack surface. Users must upload photos or screenshots of e-bills. Adding PDFs later = one registry entry meeting the C6 criteria (strip where safe, verify independently, reject active content, fail closed) + a new ADR.
**Alternatives.** `pdf-lib` in a worker thread (declined: dependency and parser risk); accept PDFs unsanitized (violates C6).

## ADR-019 — Independent second-person review for production recovery; disabled until a reviewer is designated *(final)*
**Context.** C11/F2: production financial recovery needs independent review; the project has a single developer.
**Decision.** Recovery scripts produce a hash-identified review packet; a **formally designated** reviewer (signed designation record in the private operations repository, listed in `RECOVERY_REVIEWERS`), who is neither the operator nor a member of the affected group, approves it outside the application; the script executes only with an approval whose hash matches the recomputed packet and stores the hash, designation and evidence references in the immutable recovery record. The scripts ship with an empty reviewer list: **production recovery is disabled until a reviewer is designated**; only read-only reconciliation and the protective `lock` work. No bypass.
**Consequences.** Organizational dependency; until designation, any production group that locks stays locked (reads continue). The application gains no admin surface.
**Alternatives.** Self-review with cooling-off (not independent); in-app approval UI (privileged surface, contradicts decision 3).

*(Phase 4 refinement, see ADR-023.)* The reviewer list becomes a registry signed by an independent key custodian, and approvals become Ed25519 signatures; production recovery needs three independent people (operator, reviewer, custodian).

## ADR-020 — Account deletion blocked by financial obligations; user-driven resolution only *(final)*
**Context.** C3/F3: deletion must be blocked while obligations exist; exceptional deletion needs legal review first; settlements and waivers can never be confirmed on someone's behalf.
**Decision.** `getAccountDeletionBlockers` (B1 balance, B2 pending settlement, B3 group ownership, B4 locked group) gates the future deletion flow and `anonymizeSplitIdentity` itself, which has no override. Each blocker has a documented user-driven workflow — payment, **waiver confirmed by the creditor (F4)**, confirm/reject/cancel, ownership transfer or archive — shown on a blocker screen. **Exceptional deletion is not implemented** and stays disabled until a qualified legal review approves a process and a new ADR is written.
**Consequences.** Some users can't delete their account until counterparties act. The ledger is never altered to make deletion possible. Anonymization touches only mutable identity data, preserving auditability and granting no access.
**Alternatives.** Automatic write-off on deletion (alters others' finances without consent); operator-run exceptional deletion now (declined pending legal review).

## ADR-021 — Receipt pixel decoding with `sharp` *(accepted 2026-12-08; implemented in Phase 3)*
**Context.** ADR-013's container-level sanitizer cannot detect malformed or non-image JPEG/WebP bitstreams (security §6.5).

**Decision.** Decode every upload with `sharp` (libvips) and re-encode it, storing only the re-encoded output (`services/split/receiptDecoder.js`):
- Bounds: `limitInputPixels: 50_000_000`, `failOn: "warning"`, `sequentialRead`, first frame only, 20 s timeout.
- Resize: longest side ≤ 4000 px.
- Concurrency: `sharp.concurrency(1)`, cache off, and a per-process semaphore sized from memory and process count, with a bounded queue (security §6.5).
- Pipeline: the existing structural sanitizer runs first, as a cheap pre-filter.
- Output: JPEG/WebP is stored as JPEG, PNG as PNG. Re-encoding drops all metadata by construction, and the result is verified again.

**Deployment.**
- Prebuilt binaries for linux-x64/arm64 (glibc ≥ 2.17 and musl), macOS and Windows; no compiler on the VPS.
- `npm ci` must run on the target platform; don't copy `node_modules` across OS or CPU architecture.
- Install size about 30–40 MB.
- Peak memory per decode is about width × height × 4 bytes (≈ 200 MB at the 50 MP cap), so keep 1 concurrent decode on a 1 GB VPS. CPU cost is about 50–300 ms per photo.
- libvips security fixes arrive through `sharp` releases, so the dependency must be kept updated.

**Alternatives.**
- Pure-JS decoders (`jpeg-js` and a WebP WASM port): slower, more memory and less maintained.
- `exiftool`/ImageMagick as external binaries: larger attack surface and harder deployment.
- Keeping uploads disabled indefinitely.

**Implementation notes.**
- Dependency: `sharp ^0.35.6` (libvips 8.18). The lockfile adds `sharp`, `@img/*` platform packages (all optional, installed per platform), `detect-libc` and `semver`.
- Licences: `sharp` is Apache-2.0. The prebuilt libvips binaries are LGPL-3.0-or-later; they are dynamically loaded and unmodified, which is fine for a server-side application.
- Deployment guide: `split-settle-deployment.md`.

## ADR-022 — Reconciliation with snapshot reads, checkpoints and a fenced lease worker *(accepted 2026-12-08; Phase 4 — the reconciliation core, snapshot loader, reports and read-only script were implemented in Step 4.3 on 2026-12-09; checkpoints and the write-path checks in Step 4.4 on 2026-12-09; the worker is not implemented yet)*
**Context.** Phase 4 needs scheduled full reconciliation (P14), cheap write-path checks that scale (R1), and must not introduce the outbox before Phase 6 (P2). Several instances may run the worker.
**Decision.**
- Reconciliation reads all collections in one MongoDB **snapshot session** (verified on MongoDB 7.0.24 with driver 7.2.0 in tests); without snapshot support the worker stays disabled (R2).
- A pure core `reconcileModel` computes L, K, D, E and checks R01–R16; reports are canonical JSON with a domain-separated SHA-256 `reportHash`, stored append-only for failures, checkpoints and pre-unlock runs (R4, S7).
- **Checkpoints** are written only from a clean full run, in one transaction conditional on the exact `ledgerSeq` and report hash; every full run recomputes from sequence 1 and verifies all checkpoints (S1). The write path uses the latest checkpoint for member checks and keeps a full-range sequence count. *(Step 4.4: the checkpoint is chosen by sequence, never by date, and used only after its content, `balancesHash` and linked clean `checkpoint` report are verified; an invalid one fails the write closed rather than being skipped. Checkpoint creation is implemented but needs the caller's fence, so it stays inactive until the 4.5 lease worker supplies one.)*
- A **dedicated worker** on every instance claims groups through `split_job_leases` with owner, database-clock expiry and a strictly increasing fencing token; every write of a run first performs a fenced update of its lease inside the same transaction, so a worker that lost its lease can't commit anything (S2).
**Consequences.** No outbox dependency; correct with any number of instances; write-path cost bounded by the checkpoint interval (benchmark in the phase-4 plan §5); tampering with history older than a checkpoint is found by the next full run (≤ 24 h) or, for added/removed entries, immediately by the sequence count.
**Alternatives.** Outbox-scheduled reconciliation (deferred to Phase 6); full member sums on every write (~0.4–0.5 s at 100,000 entries); unfenced leases (a paused worker could record stale results).

## ADR-023 — Signed recovery registry and approvals; three independent roles *(accepted 2026-12-08; Phase 4, not yet implemented)*
**Context.** ADR-019 binds approvals to a packet hash, but an unsigned `approval.json` can be written by the operator, reviewer identity is unverified, and group independence can't be checked.
**Decision.**
- Roles: **operator**, **reviewer**, **key custodian**; no person or key holds two. The custodian's Ed25519 key fingerprint is pinned in `scripts/split-recovery/trust.js`, which ships empty: production recovery stays disabled until three independent people exist (R3, S3).
- A custodian-signed, versioned registry lists operators and reviewers (public keys, validity, disclosed application accounts); rollback is refused.
- Operators sign packet submissions; reviewers sign approvals bound to incident, group, database, environment, operator, registry version, packet hash, steps, expected post-reconciliation hash, random `approvalId`, and an expiry ≤ 72 h (R8).
- Serialization: RFC 8785 (JCS) subset with safe integers only; domain-separated, versioned contexts (`daily-routine/split-settle/<artefact>/v1`); Ed25519 via `node:crypto`; base64url signatures and raw keys; golden test vectors (S4).
- Execution checks signatures, roles, binding, expiry (database clock), group independence against disclosed accounts, live packet/pre-state hashes, and unused `{ incidentId, step }` / `{ approvalId, step }`; `unlock` additionally requires a stored clean pre-unlock report whose hash equals the approved expectation.
**Consequences.** Approvals can't be forged by the operator without the reviewer's key, modified, reused or replayed against changed state; independence from the group is machine-checked for disclosed accounts and attested otherwise (stated limitation). No new dependency; no application endpoint.
**Alternatives.** Pull-request approval only (not machine-verifiable at execution); in-app approval (privileged surface, contradicts decision 3); hardware tokens (overkill for v1).

## ADR-024 — Equal member rights over expense records *(accepted 2026-12-10; supersedes decision 7 / D7 and the C12 role rule)*
**Context.** Expense editing was limited to the expense creator (while active) and the group owner/admins. Product direction: a group's expenses are shared records that every member should be able to correct, with accountability coming from the audit trail rather than from privileges.
**Decision.**
- Every **active** member may create, view, edit, delete and restore any expense in the group, and add or remove its receipts. `can.editExpense`, `can.addReceipt` and `can.removeReceipt` (server `services/split/permissions.js`) require only an active member; the creator, the owner and admins get nothing extra. No new role hierarchy is introduced for expenses.
- Group roles (owner/admin/member) remain for **group management only** (settings, members, invites, archive, delete, ownership transfer). `SplitGroup.createdBy`, `SplitExpense.createdBy/createdByMember` and `SplitExpenseRevision.actorRole` stay as metadata; none grants expense rights.
- Accountability: each create/edit/delete/restore writes, in the same transaction, an immutable revision (actor member and user, action, timestamp, full snapshot — consecutive versions give before/after) and an immutable activity record (actor, action, timestamp, revision version, amount before/after). Both are append-only (`models/split/immutable.js`); there are no API routes to change or delete them. The per-expense history (`GET …/expenses/:id/revisions`) is visible to every active member; former members see it for expenses that involve them. The group-wide feed (`GET /groups/:id/activity`) remains Phase 6.
- The UI shows "Created by [member name]", offers edit/delete/restore to every active member, shows actors by name (never by role), and no longer labels the owner in member lists.
- Unchanged: access resolution (non-members 404, former members read-only), group locks and archive gates, `MEMBER_INACTIVE` protection of former members' amounts, transactions, ledger reversals, idempotency, reconciliation, verified balances and redaction, recovery controls.
**Consequences.** Any member can correct mistakes without waiting for the creator or an admin; a malicious or careless change is fully visible in the history and reversible by any member (restore / edit back). Disputes rely on the history and, from Phase 5, on flags.
**Alternatives.** Keep creator/admin-only edits (rejected by product); a per-group "members can edit any expense" setting (rejected: introduces configuration-dependent permissions); approval workflows for edits (out of scope for v1).

## ADR-025 — Settlement limits and lock behaviour *(accepted 2026-12-10; Phase 5, derived from the approved rules)*
**Context.** Financial rules §7.1 limit payments and waivers to the "outstanding debt from payer to receiver" without defining it, and FL-2 says "all financial writes" stop while a group is locked without listing settlement transitions.
**Decision.**
- *Outstanding debt* = `min(max(0, −balance(payer)), max(0, balance(receiver)))` over the group's confirmed ledger balances. It is the most the payer can pay the receiver without either crossing zero. Pairwise rows are explicitly "not separate debts" (phase-4 plan §9.2), so they are not used. Every suggested payment satisfies the bound by construction, so paying a suggestion never asks for overpayment confirmation. Pending settlements are not subtracted (SL-6: "current confirmed balances").
- Limits are checked at creation against the cached balances. At confirmation they are re-checked against the balances that `ledger.append` has just verified (write-path check C), before the transaction commits; a refused confirmation changes nothing.
- Every settlement write passes the financial group gate: record, waiver, reversal request, confirm, reject and cancel. While locked these answer `423 GROUP_LOCKED`; reads are redacted (amounts `null`, `pendingSettlements` empty, ledger sequences of transitions hidden).
- Settlement documents get a field allow-list guard: after creation only `status`, `statusChangedAt`, `ledgerEntry`, `reminders`, `updatedAt` and the `*User` references can change, and `status` only under a `{ status: "pending" }` filter. Transitions are append-only, with a unique `{ settlement, terminal }` index: one creation record, at most one terminal record.
- Reconciliation check R10 verifies settlements (report version 2, `inputs.settlements`).
**Consequences.** Settling up is limited only by real balances; a drifted cache can't let an over-limit confirmation through; locked groups freeze settlements entirely.
**Alternatives.** Pairwise limits (rejected: contradicts the approved copy and would flag suggested payments as overpayments); allowing reject/cancel while locked (rejected: FL-2 treats settlement state as financial, and amounts are hidden then anyway).

## ADR-026 — Overall balance per person *(accepted 2026-12-10; Phase 7, user decision 1)*
**Context.** `GET /balances`, the module home, People views and the dashboard card show "who owes whom" across groups. Group balances are verified per group (ADR-022/Phase 4) and may be hidden while a group is locked or unverified.
**Decision.** The overall balance with a person is the **sum of the verified pairwise balances** between the user and that person over every group they share, **direct groups included**. A group whose balances are locked or can't be verified contributes nothing and is counted in `groupsBeingChecked`, which the UI shows as "N groups are being checked and not included". Registered people are keyed by user id (`u:<userId>`); placeholders are separate entries per group (`m:<groupId>:<memberId>`), because a placeholder isn't a person across groups. Totals: "you owe" = Σ negative person totals, "you're owed" = Σ positive ones, net = their difference; all sums in BigInt and checked to stay safe integers. Settling across groups at once stays out of scope (Phase 8).
**Consequences.** A figure shown overall always comes from verified group balances; a lock in one group can't leak amounts through totals. Overall figures can change when a group finishes being checked, which the copy says.
**Alternatives.** Sum of group balances regardless of counterpart (rejected: doesn't answer "to whom"); including unverified groups with a warning (rejected: violates "verified balances only").
