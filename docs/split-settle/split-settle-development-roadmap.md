# Split & Settle — Development Roadmap

**Status:** Revision 4 — final (D1–D10, C1–C14, F1–F4) · **Team:** one developer
**Rule:** each phase is independently testable, shippable behind a flag, and leaves existing features untouched.
**Related:** [Testing strategy](split-settle-testing-strategy.md) · [ADRs](split-settle-architecture-decisions.md) · [Decision matrix](split-settle-product-requirements.md#9-decision-matrix-final)

---

## 0. Sequencing rationale

```mermaid
flowchart LR
  P1[1 Foundation, engine,<br/>transaction + idempotency infra] --> P2[2 Groups + members]
  P2 --> P3[3 Expenses + ledger + receipts]
  P3 --> P4[4 Balances, reconciliation,<br/>locks + recovery]
  P4 --> P5[5 Settlements + disputes]
  P5 --> P6[6 Activity, notifications,<br/>anonymization]
  P4 --> P7[7 Dashboard card + analytics]
  P6 --> P8[8 Advanced + reporting]
  P7 --> P8
```

- **Engine and write infrastructure first.** The money engine, `runFinanceTransaction`, the group gate, idempotency keys and the outbox are built and tested in Phase 1, before any feature uses them — retrofitting concurrency or idempotency is where correctness bugs come from.
- **Ledger with the first money write** (Phase 3), never retrofitted.
- **Integrity before settlements.** Reconciliation, locks and recovery scripts (Phase 4) exist before real payments are recorded (Phase 5).
- **Audit from day one.** Activity, revisions and transitions are written in the same transactions from Phase 2/3; Phase 6 adds feeds and notifications.
- Analytics (7) is read-only and can run parallel to 5–6.

Feature flags: `SPLIT_SETTLE_ENABLED` (server; routes and outbox worker off when false) and `VITE_SPLIT_SETTLE_ENABLED` (client; nav item, routes and dashboard card hidden).

### External dependencies (non-code)
| Item | Effect until resolved | Source |
|---|---|---|
| Formally designate an independent recovery reviewer (signed designation record + `RECOVERY_REVIEWERS` entry) and set up the private operations repository | Development and launch can proceed; **production recovery stays disabled**, so a group that gets locked in production stays locked (reads continue) | F2, ADR-019 |
| Legal review of any exceptional account-deletion process | **Exceptional deletion stays unimplemented**; deletion-blocker checks and the blocker screen ship in v1 | F3, ADR-020 |

PDF support was declined for v1 (F1) and debt waivers were approved (F4); neither is an open dependency.

---

## Phase 1 — Foundation, financial engine and write infrastructure

Backend
- Engine: currency registry, money parse/format, allocate, five split methods (fractional shares), multi-payer validation, netting/edges, settlement effect, simplify, validation codes. *(As built: netting/edges arrived in Phase 3; `simplify` was not built and moves to Phase 4; the settlement effect belongs to Phase 5.)*
- `SplitError`, `asyncHandler`, module error middleware; `/api/v1/split` router behind the flag; `POST /split/preview`.
- Write infrastructure: `runFinanceTransaction` (no fallback), `groupGate`, `split_idempotency_keys` + `requireIdempotencyKey`, `split_outbox` + worker with leases.
- Generalize `immutable.js` (`purgeKey`) and `gridfs.js` (bucket name), defaults unchanged.
- Local replica set in `docker-compose.yml`; README section for `MONGO_URI` with `replicaSet=rs0`.
- Forbidden-pattern check script.

Frontend: `features/split-settle/lib/money.js` + preview engine copy; `MoneyInput`, `ShareInput` (string-based); client `test:unit`.

**Exit:** all engine examples and properties pass; idempotency and gate proven by the two-instance concurrency harness on a dummy operation; existing `npm test` green on both topologies.

## Phase 2 — Groups and member management
Backend: `SplitGroup` (members, cache, `ledgerSeq`, `writeSeq`, `financialLock`), `SplitActivity`, `SplitInvite`; group CRUD, ownership transfer, members (search + placeholders), roles, leave/remove with in-transaction ledger-sum and pending-settlement guards, archive/delete, invites, direct groups, `loadGroupAccess` with **former-member read-only** access.
Frontend: `SplitLayout` + module bottom bar; sidebar item; groups list; create-group sheet; Members tab; member picker; invite sharing and acceptance; former-member banner.
**Exit:** role matrix and former-member access tests green; 375 px group creation < 60 s without overflow.

*Phase 2 implementation notes.*
- Phase 1 infrastructure was built here only as far as Phase 2 needs it: `runFinanceTransaction` (no fallback, ~5 s budget), group gate, permanent idempotency records, module error handler, rate limiters, feature flag. Not built yet: outbox, `POST /preview`, client money library, docker-compose replica set.
- The leave/remove/delete guards already read `split_ledger_entries` and `split_settlements` inside the transaction (empty until Phases 3 and 5); cache drift found by a guard locks the group.
- No lock/unlock API (FL-4/FL-5): an internal `lockService.lockGroup` sets the lock (used for cache drift); unlocking arrives with the Phase 4 recovery scripts.
- Limits: 50 active members, 100 member records (active + former) per group.
- Frontend: groups list, create/settings sheet, group page with members and actions, add-member sheet (search + placeholder), invite dialog (create, copy, share, revoke), invite page `/split/invite/:token`, banners for former member / locked / archived. The module bottom bar waits until a second section (expenses) exists. After signing in from an invite link the user returns to the dashboard and reopens the link (the auth flow was not changed).
- Client flag `VITE_SPLIT_SETTLE_ENABLED=true` adds the sidebar item and routes; server flag `SPLIT_SETTLE_ENABLED=true` mounts the API. Neither is set in the committed `.env` files.

## Phase 3 — Expenses, ledger and receipts
Backend: `SplitExpense`, revisions, `SplitLedgerEntry`, ledger service (post/reverse, invariants, cache), create/edit/delete/restore with **equal rights for every active member** (revised 2026-12-10, ADR-024; originally creator/admin, C12) and permanent revisions, durable idempotency records (C13), duplicate warning, recalculation check, personal expenses; receipts with magic-byte check, **image metadata stripping** (`imageMetadata.js`), HEIC and PDF rejection (C7, F1), sanitizer registry for future formats, pending→attached lifecycle and cleanup.
Frontend: Add-expense stepper (five methods, fractional shares to 0.01, multiple payers, live remainder, sensitive-information helper text — C5), expense list/detail/history, conflict dialog, receipts upload with client re-encoding, personal expenses.
**Exit:** randomized simulation (expenses only) green; GPS fixtures stripped; HEIC/PDF rejected; equal split add < 15 s on mobile.

*Phase 3 decisions (approved).* Server `POST /preview`, no client engine (ADR-011 revised). Split-only GridFS helper. Outbox and notifications deferred to Phase 6 (bounded pending cleanup on upload + `scripts/split-receipt-cleanup.js`). Reconciliation service deferred to Phase 4 (test-only helper now). Group expenses only — personal expenses move to Phase 7. Restore included. Exact normalized-description duplicate check. Idempotent receipt upload/removal. Reversal + new entry for every edit. Group header shows only the viewer's balance; bottom bar in Phase 4.

*Phase 3 — ADR-021 (accepted 2026-12-08).*
- Receipts are decoded and re-encoded with `sharp` (security §6.5; `receiptDecoder.js`), and the decoder is limited per process by a semaphore.
- Real decodable fixtures are generated with sharp in `test/split/helpers/images.js`. The byte-built fixtures remain under `images.structural`.
- Upload flags are still off by default. Deployment: `split-settle-deployment.md`.

*Phase 3 implementation notes.*
- Create/edit accept `payersEqually` as well as `payers`; the server computes the equal payer split with the engine (same function as the preview), so the client never sends preview results back.
- Sanitizers verify structure, not just signatures: PNG IDAT is inflated (Node `zlib`) and must equal the size implied by IHDR with valid filter bytes; JPEG SOF/SOS lengths and component counts; WebP VP8/VP8L/VP8X headers; ≤ 16 384 px per side, ≤ 50 MP. No new dependency.
- Receipt uploads check transaction support before storing anything; on a standalone server nothing reaches GridFS.
- The ledger's `{source.type, source.id, source.version, kind}` index is a full unique index (no partial filter). `sequence` and `source.version` must be safe integers ≥ 1. The Phase 2 guard-test fixture now seeds schema-valid `correction` entries.
- Frontend: expense list (cursor pagination, deleted toggle), add/edit sheet driven by `POST /preview` (300 ms debounce, Save enabled only for a successful preview of the exact current input), duplicate and conflict dialogs, detail sheet with history, delete/restore and receipts (canvas re-encoding to JPEG ≤ 2000 px before upload), own balance in the group header. Bottom bar and per-person balances wait for Phase 4.

## Phase 4 — Balances, reconciliation, locks and recovery
Backend: ledger-based balances, pairwise and simplified views, overall per-person balances; `reconciliation.service` (four views, structural checks); automatic locks; scheduled reconciliation via outbox; recovery scripts (`lock`, `unlock`, `rebuild-cache`, `post-correction`, `repost-missing`, `reverse-duplicate`) with dry-run **review packets, approval verification bound to the packet hash** (C11), incident ids and `split_recovery_actions`; operator and reviewer runbook in the module README.
Frontend: balances UI, Home summary, People views, locked-group banner.
**Exit:** recovery test suite green (drift, gap, duplicate, interrupted operation, approval enforcement); balances match hand-calculated scenarios.

*Phase 4 plan (approved 2026-12-08; Steps 4.1–4.8 implemented by 2026-12-10, status in the [phase-4 plan](split-settle-phase-4-plan.md) §0.5; production recovery and the reconciliation worker stay disabled until their prerequisites are verified). Changes to the description above:*
- **Debt simplification is built here** (P1): `engine/simplify.js` — exact-match first pass, then largest creditor/debtor, never longer than the loop alone. It was listed for Phase 1 but never built. Likewise the testing strategy's simplify property moves to Phase 4.
- **Scheduled reconciliation uses a separate lease-based worker, not the outbox** (P2); the outbox stays in Phase 6. Full reconciliation runs at least daily even without new entries (P14).
- **Overall per-person balances (`GET /balances`), Home summary and People views move to Phase 7** (P11). Phase 4 delivers group-level balances: group page tabs, Balances tab, member balance sheet, locked banner. The module bottom bar is deferred until its destinations exist (P10).
- Added: write-path integrity checks with checkpoints (R1), fenced worker leases (S2), append-only reconciliation reports (R4, S7), public incident references (R6, S5), redaction of all amounts while locked (R7, S6), a custodian-signed reviewer registry and Ed25519-signed approvals with a 72-hour validity (R3, R8, S3, S4).
- **Production recovery stays disabled** until three independent people hold the operator, reviewer and key-custodian roles.
- **Exit (revised):** all Phase 1–4 suites green; reconciliation, checkpoint, lease, recovery, recovery-crypto and redaction suites green; balances match hand-calculated scenarios; write-path benchmark recorded at 100 / 1,000 / 10,000 / 100,000 entries; Notes untouched.
- **Estimate (revised):** about 25.5 working days (≈ 5 weeks) instead of 1.5 weeks.

## Phase 5 — Settlements and disputes
Backend: `SplitSettlement` (kinds payment/reversal/waiver, stored `confirmerMember`), `SplitSettlementTransition`, record → confirm/reject (confirmer only) / cancel (authorized canceller, reason), `confirmNow`, reversal role rules (C10), waivers, limit checks, manual + scheduled reminders (never state changes, C2/C8), invite emails for placeholders, pending list, expense dispute flags.
Frontend: Settle-up flow with honest pending copy, confirmer banner, state chips and timeline, Remind / Share invite / Email invite, "Report a mistake" reversal flow, Forgive / Ask to forgive, expense flagging.
**Exit:** state-machine and authorization tests incl. no-auto-confirm and no-auto-cancel time-travel tests, reversal matrix; full trip scenario ends with all balances zero via confirmed settlements; concurrency suite incl. parallel confirms.

*Status 2026-12-10: implemented (uncommitted). ADR-025 (limits = min(payer debt, receiver credit); every settlement write passes the financial gate). Reconciliation check R10 covers settlements (report version 2). Reminders and invite emails were built with the Phase 6.1 outbox; the worker that sends them is off by default. Tests: `test:split-settlements` (20), redaction suite extended to settlement routes.*

## Phase 6 — Activity, notifications and identity lifecycle
Backend: activity feeds (filtered for former members, left or removed — C1), `SplitNotification`, outbox-driven notifications, `/split/preferences` with **email opt-in off by default** (C14), `/split/account/deletion-check` with explanations and resolution actions (C3), `anonymizeSplitIdentity` service (refuses with blockers, no override — F3).
Frontend: Activity tab/page with readable diffs, notification bell, Settings → Split & Settle (email opt-ins), **account-deletion blocker screen** (UI/UX §3.7b).
**Exit:** every financial action and transition appears in activity; anonymization scan test green.

*Status 2026-12-10: implemented (uncommitted). Outbox + worker (`SPLIT_OUTBOX_WORKER_ENABLED`, default off; deployment §9). `anonymizeSplitIdentity` exists as a service only (no route): the account-deletion flow that would call it is outside Split & Settle. Settlements keep the immutable `recordedBy` user id after anonymization, like revisions and transitions. Tests: `test:split-phase6` (15).*

## Phase 7 — Dashboard card and analytics
Backend: `/split/preferences`, `/split/dashboard/summary`, `/split/dashboard`, `/split/reports/spending`.
Frontend: **compact Expenses card on the existing main dashboard** (visible by default for all users, C4; independent loading; hide/mask controls), Settings section, module Home cards, Insights with SVG charts and list alternatives.
**Exit:** card respects preferences and never breaks the main dashboard on error; report totals = list totals; viewport checklist on all screens.

*Status 2026-12-10: implemented (uncommitted). ADR-026 overall balances. Personal expenses (moved here from Phase 3) live in `split_expenses` with `scope: "personal"`, no ledger. Module layout with bottom bar (`SplitLayout`); routes Home / Groups / People / Personal / Insights / Activity / Settings. The viewport checklist could not be run in the build environment (no browser) and remains a manual step. Tests: `test:split-phase7` (4) plus client unit tests.*

## Phase 8 — Advanced features and reporting (after v1 feedback)
Recurring expenses · CSV export · printable statements · refunds · custom categories · budgets · reminders · additional currencies (registry entries + tests) · Playwright E2E · PDF receipts (new sanitizer meeting the C6 criteria + new ADR) · settle-all across groups · exceptional account deletion (only after legal approval, F3).

---

## Effort estimate (solo developer, rough)

| Phase | Estimate |
|---|---|
| 1 | 1.5–2 weeks (engine + write infrastructure) |
| 2 | 1.5 weeks |
| 3 | 3 weeks |
| 4 | ~~1.5 weeks~~ → ≈ 5 weeks (balances, simplification, reconciliation with checkpoints and fenced worker, signed recovery tooling, redaction) |
| 5 | 2 weeks (kinds, reminders, invites) |
| 6 | 1 week |
| 7 | 1–1.5 weeks |
| **v1 total** | **~12–13 weeks** (revisions 3–4 add reversal/waiver kinds, reminders, recovery review tooling, ownership transfer and the deletion-blocker screen; PDF support removed) |

---

## Architectural risks and mitigations

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | Developers run a standalone MongoDB → finance writes refused | Medium | Dev friction | Decision 10: docker replica set in Phase 1; clear 503 message pointing to setup docs |
| R2 | Client preview engine diverges from the server engine | Medium | Confusing save errors | Golden vectors in both suites; server mismatch check |
| R3 | Atlas storage filled by receipts | Medium | App-wide outage | Re-encoding, 5 MB cap, quotas, monitoring; object storage later (ADR-010) |
| R4 | Render cold starts → client retries | Medium | Duplicates / UX | Atomic idempotency keys; same key on retry |
| R5 | No email verification in the app | Certain | Account-linking abuse | Invite-link-only linking |
| R6 | Write-conflict retries under bursts on one group (the group gate serializes all financial writes per group) | Low–Medium | Latency, occasional 503 | Small groups; early gate; 5 s budget; client retry with same key. Monitor `TXN_RETRIES_EXHAUSTED` |
| R7 | Hand-written image metadata stripper misses a metadata variant | Medium | Privacy leak | Fail-closed post-strip verification; fixture corpus; client re-encode as first layer; HEIC rejected (ADR-013) |
| R7a | Users expect PDF receipts (e.g. e-bills) and can't upload them in v1 | Medium | Friction | Clear format message; screenshot suggestion; registry ready for a future sanitizer (ADR-018) |
| R8 | Settlements to placeholders stay pending indefinitely (accepted, C2) | High | Balances look unsettled; members confused | Clear "needs to join" copy; invite link and email; pending amounts shown next to balances |
| R9 | Strict confirmer-only confirmation and no auto-cancel; unresponsive confirmers leave items pending forever (accepted, C8) | Medium | Frustration; blocks leaving and account deletion | Reminders (3/7/30 days + manual); canceller can cancel with reason; blockers listed clearly |
| R10 | Production recovery is disabled until a reviewer is designated, and later depends on the reviewer's availability (C11, F2) | Medium | A locked group stays locked (reads still work) | Designate a reviewer early, ideally two; packets prepared quickly; lock is protective, so waiting is safe; affected members see a clear banner |
| R10a | Approval evidence lives outside the application (private repo / signed email) | Low | Weaker audit if lost | Recovery record stores packet hash + evidence reference; repository access controlled; approvals reproducible from hash |
| R11 | No account-deletion flow exists; the blocker check (C3) is a contract that future code must honour | Medium | Deletion bypassing Split & Settle | `deletion-check` endpoint; `anonymizeUser` re-checks blockers itself; module README and a test asserting the contract |
| R11a | Users who can't clear blockers (unresponsive or placeholder counterparties, or a locked group without a reviewer) can't delete their account; no exceptional path exists in v1 (F3) | Medium | Compliance exposure if a legal erasure request arrives | Waivers, reminders, invites; blocker screen; such requests handled outside the product by the product owner until legal review approves a process |
| R16 | Permanent idempotency records grow without bound (C13) | Low | Storage | Compact hashed format, ~100 bytes per operation including its index (1 M operations ≈ 100 MB); no personal data; monitor |
| R17 | Users enter sensitive data in free text, which is retained after anonymization (C5) | Medium | Privacy | Helper text warnings; no names copied into immutable records by the system |
| R12 | Shared files touched (`routes/index.js`, `server.js`, `Sidebar.jsx`, `DashboardPage.jsx`, `immutable.js`, `gridfs.js`, `docker-compose.yml`) | Certain, small | Regressions | Backward-compatible defaults; feature flags; existing suites as gate; dashboard card isolated with its own error boundary |
| R13 | Outbox worker on every instance adds background load / polling | Low | Minor DB load | 5 s interval with jitter; indexed claim query; disabled when flag off |
| R14 | Scope growth (integrity tooling, disputes, privacy) on a solo project | High | Delay | Phases with exit criteria; Phase 8 only after v1 feedback |
| R15 | Express 5 / Mongoose 9 transaction API details | Medium | Subtle bugs | Follow `noteHistory.service.js` usage; concurrency suite |
