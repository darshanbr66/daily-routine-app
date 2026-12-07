# Split & Settle — Architecture Decision Records

**Status:** Revision 4 — final. ADR-001 to ADR-017, ADR-019 and ADR-020 *Accepted*; ADR-018 *Declined for v1* (final decisions F1–F4, 2026-12-07). No ADR is pending.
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
**Consequences.** Full audit trail; provable balances; small write amplification.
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
**Decision.** Bucket `splitReceipts`; client re-encoding; 5 MB, 5 per expense, per-user quota; pending→attached lifecycle.
**Alternatives.** Object storage now (premature).

## ADR-011 — Client keeps a preview copy of the engine
**Decision.** Small ESM copy for instant feedback, verified by golden vectors; server recomputes and rejects mismatches.
**Alternatives.** Preview API per keystroke; shared workspace package.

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

## ADR-020 — Account deletion blocked by financial obligations; user-driven resolution only *(final)*
**Context.** C3/F3: deletion must be blocked while obligations exist; exceptional deletion needs legal review first; settlements and waivers can never be confirmed on someone's behalf.
**Decision.** `getAccountDeletionBlockers` (B1 balance, B2 pending settlement, B3 group ownership, B4 locked group) gates the future deletion flow and `anonymizeSplitIdentity` itself, which has no override. Each blocker has a documented user-driven workflow — payment, **waiver confirmed by the creditor (F4)**, confirm/reject/cancel, ownership transfer or archive — shown on a blocker screen. **Exceptional deletion is not implemented** and stays disabled until a qualified legal review approves a process and a new ADR is written.
**Consequences.** Some users can't delete their account until counterparties act. The ledger is never altered to make deletion possible. Anonymization touches only mutable identity data, preserving auditability and granting no access.
**Alternatives.** Automatic write-off on deletion (alters others' finances without consent); operator-run exceptional deletion now (declined pending legal review).
