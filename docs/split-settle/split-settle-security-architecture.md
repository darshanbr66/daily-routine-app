# Split & Settle — Security Architecture

**Status:** Revision 4 — final (D1–D10, C1–C14, F1–F4)
**Related:** [Financial rules](split-settle-financial-rules.md) §7, §11–12 · [Backend architecture](split-settle-backend-architecture.md) · [Database design](split-settle-database-design.md) · [API](split-settle-api-specification.md)

---

## 1. Assets and threats

| Asset | Threat | Impact |
|---|---|---|
| Ledger and balances | Tampering, double posting, races across instances, rounding exploits | Wrong money owed between real people |
| Group data | Unauthorized access (including by application admins) | Privacy breach |
| Settlements | False "I paid" claims; confirming on someone's behalf | Debt wrongly erased |
| Receipts | Malicious uploads; location/device metadata leaks | XSS/malware; privacy breach |
| Invite links | Theft/guessing | Stranger inherits a member's balances |
| History | Deletion/alteration | Disputes unresolvable |
| Identity after account deletion | Names/emails persisting in records | Privacy/legal exposure |

---

## 2. Reused controls (already in the app)

| Control | Source |
|---|---|
| JWT access tokens + rotating refresh sessions with replay detection | `auth.service.js`, `UserSession` |
| Active-account check per request; role read from DB | `auth.middleware.js` → `findActiveUser` |
| `helmet`, CORS restricted to `CLIENT_URL` | `app.js` |
| JSON body limit 100 KB with 413 | `app.js` |
| Per-IP/per-user rate limiting with `TRUST_PROXY` | `express-rate-limit` |
| Rate-limited user search | `routes/user.routes.js` |
| Upload allow-list and size limit | `upload.middleware.js` (receipt-specific variant) |
| Append-only audit pattern | `models/immutable.js` (generalized with `purgeKey`) |

---

## 3. Authorization model

### 3.1 Access levels
`loadGroupAccess` runs on every group-scoped route:
1. Invalid `groupId` → 404.
2. Caller is an **active** member → `access: "active"`.
3. Caller is a **former** member (`left`/`removed`, not anonymized) → `access: "former"` (read-only, filtered).
4. Otherwise → **404** (no existence oracle).

Sub-resources are always queried with the group id (`{ _id, group }`).

### 3.2 Role matrix (active members)

| Action | Owner | Admin | Member |
|---|---|---|---|
| View group, expenses, balances, activity | ✓ | ✓ | ✓ |
| Add expense | ✓ | ✓ | ✓ |
| Edit / delete / restore any expense | ✓ | ✓ | ✓ — equal rights, whoever created it (ADR-024; supersedes decision 7) |
| Add / remove receipts on any expense | ✓ | ✓ | ✓ (ADR-024) |
| Flag an expense they're involved in | ✓ | ✓ | ✓ |
| Resolve a flag | ✓ | ✓ | ✓ (ADR-024) |
| Record a payment | ✓ | ✓ | ✓ |
| Request a reversal of a confirmed payment/waiver | only if ledger payer or ledger receiver of the original | same | same |
| Record a waiver (forgive) | only as the **creditor** | same | same |
| Request a waiver (ask to forgive) | only as the **debtor** | same | same |
| Confirm / reject any settlement | **only the stored `confirmerMember`** — receiver (payment), creditor (waiver), counterparty of the requester (reversal); role table: financial rules §7.1 | same | same |
| Cancel a pending settlement | payment: recorder or ledger payer · waiver: recorder · reversal: requester | same | same |
| Transfer ownership | ✓ (to an active registered member) | ✗ | ✗ |
| Send a reminder / email an invite to a placeholder | recorder, payer or requester / any active member (rate-limited) | same | same |
| Add members | ✓ | ✓ | if `membersCanAddMembers` |
| Remove members, roles, settings, invites | ✓ | ✓ (not the owner) | ✗ |
| Leave | after transferring ownership | ✓ | ✓ |
| Archive / delete group | ✓ | archive only | ✗ |
| Lock / unlock, ledger corrections | ✗ — operator recovery scripts only | ✗ | ✗ |

### 3.3 Former members (decision 2)

| Record | Former member can read |
|---|---|
| Group name, icon, currency, status | ✓ |
| Member display names | ✓ (no emails, no other members' balances) |
| Own balance history and final balance | ✓ |
| Expenses where they were payer or participant (all revisions, receipts) | ✓ |
| Settlements where they were ledger payer, ledger receiver, recorder, requester or confirmer (with transitions) | ✓ |
| Activity where they are in `involvedMembers` | ✓ |
| Expenses/settlements not involving them, other balances, invites, later member changes | ✗ |
| Any write | ✗ (`403 READ_ONLY_FORMER_MEMBER`) |

**Removed members get exactly the same read-only access as members who left (C1)** — restricted to records involving them. Access ends on anonymization.

Edge cases:
- A former member is re-added → becomes active again with the **same member id**; full access resumes; their history is continuous.
- An expense involving a former member is edited later by an admin (amounts for the former member unchanged, financial rules §9 #9–10) → the former member can see the new revision.
- A former member's account is blocked by the app (existing `status: blocked`) → no access at all (authentication fails).

### 3.4 Application administrators (decision 3)
- The host app's `admin` role grants **no** access to any Split & Settle endpoint beyond that of a normal user. No admin endpoints exist.
- The existing admin pages (`features/admin/*`, `admin.service.js`) are **not** extended with financial data. If aggregate usage numbers are wanted later, they must be counts only (number of groups/expenses), never amounts, names or descriptions — and require a separate decision. *Decided 2026-12-30:* the admin User Details page shows, per user, the number of active and past groups, group expenses added, pending settlements and personal expenses (`server/src/repositories/adminSplit.repository.js`); nothing else.
- Database operators (the developer) can technically read the database; their *write* access to financial data is governed by the controlled recovery procedure (financial rules §11.8), every action recorded in `split_recovery_actions`.

### 3.5 Settlement verification (decision 8, C2, C8, C10)
- Every settlement (payment, reversal, waiver) starts `pending` and affects no balance.
- Only the stored `confirmerMember` can confirm or reject: the receiver for payments, the creditor for waivers, the requester's counterparty for reversals. Not the recorder (unless they are the confirmer), not the owner/admin, not an app admin, not an operator.
- **No automatic confirmation or cancellation** of any kind: no timeouts, no placeholder exception, no proxy confirmation. Time only triggers reminders.
- A confirmer recording a settlement they confirm (e.g. "I received ₹400") sends `confirmNow: true`, producing two audited transitions.
- Cancellation is limited to the recorder/payer (payment), requester (reversal) or recorder (waiver), always with a reason.
- Transitions are status-conditional database updates; each writes an immutable transition record (actor, capacity, reason) and an activity record in the same transaction.

### 3.6 Placeholders and invites
The app has no email verification (`isEmailVerified` is never set), so:
- Placeholder emails are never used to auto-link.
- Linking only via invite link: 32 random bytes, base64url, stored as SHA-256 hash, 14-day expiry, single use (conditional update), revocable.
- Accepting requires sign-in; the user must not already be an active member; anonymized members can't be linked.
- Invite preview reveals only group name, inviter display name and placeholder name.
- **Invite emails** to placeholders (C2) are sent only when an active member explicitly asks, to the address that member entered; max 1 per 24 h and 3 per invite; the email contains the inviter's display name, group name and the link — no amounts. This is the only email sent to people without an account.

### 3.7 Account deletion blockers and anonymization (decision 4, C3, C5, F3)
- **Deletion is blocked** while any blocker exists: B1 outstanding balance, B2 pending settlement in any role, B3 ownership of a group with other active members, B4 membership of a locked group (financial rules §11.9). The blocker screen explains each one and links to its resolution workflow (§11.10): payment, waiver, confirm/reject/cancel, ownership transfer or archive.
- **No exceptional deletion in v1** (F3): there is no override, no operator path and no script. It stays disabled until a qualified legal review approves a process.
- **Anonymization cannot destroy auditability:** it changes only mutable member fields and denormalized user references; immutable collections and idempotency records are untouched (verified by checksum tests); member ids are preserved, so every historical record still resolves.
- **Anonymization cannot grant access:** anonymized members have `user: null` and `anonymized: true`, both checked by `loadGroupAccess`; their invites are revoked in the same transaction; invite acceptance refuses anonymized members; no email-based linking exists.
- **Descriptions, notes and settlement references are not altered (C5).** Users are warned in the UI not to enter sensitive personal information (bank/card numbers, ID numbers, health details, passwords) in these fields.

### 3.8 Operators and independent review (C11)
- **Production recovery is disabled until a reviewer is formally designated (F2)**: the scripts ship with an empty reviewer list and refuse every production action except read-only reconciliation and `lock`.
- Once enabled, every production action other than `lock` requires prior approval by the designated independent reviewer (not the operator, not a member of the affected group), verified by the script against the hash of the reviewed dry-run packet (financial rules §11.8).
- Review packets contain member ids, amounts and ledger entries but no names or emails; they are shared only through the private operations repository.
- The reviewer has no database access; approval evidence (pull-request approval and `approval.json`, or signed email) is referenced from the immutable `split_recovery_actions` record.

*(Phase 4, approved — R3, R8, S3, S4; full design in the [phase-4 plan](split-settle-phase-4-plan.md) §8. Supersedes the evidence model above.)*
- **Three separate people:** operator, reviewer and **key custodian** (holds the product-owner registry key). No person or key may hold two roles. Until three independent people exist, the pinned custodian key in `scripts/split-recovery/trust.js` stays empty and production recovery stays disabled (reconciliation, the snapshot probe and `lock` only).
- **Reviewer identity** comes from a custodian-signed registry (Ed25519 public keys, validity dates, disclosed application accounts, designation reference); registry rollback is refused.
- **Binding and integrity:** the reviewer signs, with Ed25519 over domain-separated, versioned canonical JSON (RFC 8785 subset; base64url signatures), an approval naming the incident, group, database, environment, operator, registry version, packet hash, steps and expected post-reconciliation report hash, with a random `approvalId` and an expiry of at most 72 hours. Any modified byte fails verification; a signature for one context never verifies in another.
- **No reuse:** unique `{ incidentId, step }` and `{ approvalId, step }`; a changed database state changes the packet and pre-state hashes.
- **Group independence:** execution refuses if any member record of the group (active, former or anonymized) belongs to an account the reviewer disclosed (user id or email) or matches a placeholder email. Undisclosed accounts are covered only by the reviewer's signed attestation — a stated limitation.
- **Operators** have their own identity type (`op:<id>`) and sign their packet submissions; they never act as an application user.
- **Members** see only a short public reference (`R-XXXX-XXXX`) and the lock date; internal incident ids, database names, reviewer details and recovery information are never exposed.

---

## 4. Financial integrity controls

| Risk | Control |
|---|---|
| Float rounding | Integer minor units, BigInt intermediates, strict parsing |
| Manipulated client shares | Server recomputes; mismatch → 422 |
| Invalid amounts | Safe-integer and range checks; JSON numbers only |
| Double submission / retries | `Idempotency-Key` stored durably in the same transaction; permanent unique indexes |
| Races across multiple instances | Group gate write as first transaction step; unique ledger sequence; optimistic versions; conditional transitions (financial rules §12) |
| Partial writes | Single transaction; no non-transactional fallback |
| Silent history rewrite | Immutable models; no update/delete endpoints |
| Cache drift | Ledger is truth; reconciliation; automatic group lock; *(Phase 4)* every displayed figure verified at one sequence, and all amounts redacted while locked |
| Stale or duplicate background workers *(Phase 4)* | Fenced leases (owner, database-clock expiry, fencing token); every result write fenced inside its transaction |
| Tampered checkpoints or old entries *(Phase 4)* | Full reconciliation recomputes from sequence 1 and verifies every checkpoint at least daily; write path checks full sequence continuity |
| Escaping debt by leaving | In-transaction ledger sum must be 0; no pending settlements |
| Mass assignment | Whitelisted DTOs; `role`, `balanceMinor`, `status`, `ledgerSeq`, `financialLock` never read from requests |
| Operator mistakes | Production recovery disabled until a reviewer is designated; dry-run default, incident id, DB-name confirmation, **independent reviewer approval bound to the packet hash**, immutable recovery records, reconciliation before unlock |
| Old retries (months or years later) | Permanent, compact idempotency records (financial rules CC-9) |

---

## 5. Input handling

- **NoSQL injection:** string-only query values; whitelisted bodies; ObjectId validation; no `$where`; escaped regex for any future search.
- **XSS:** plain-text fields rendered by React; length limits; control characters stripped.
- **CSV export:** cells starting with `= + - @`, tab or CR prefixed with `'`.
- **Dates:** strict format + calendar validity.

---

## 6. Receipts and metadata stripping (decision 5)

### 6.1 Pipeline
```
client: pick file → decode + canvas re-encode to JPEG, longest side 1600 px  ← drops EXIF, applies orientation
server: size ≤ 5 MB → declared type in allow-list (JPEG, PNG, WebP) → magic bytes match → sanitizer for that type
        → verify sanitized → GridFS (pending) → attach          any failure → 422, nothing stored
```
The server does not trust the client's re-encoding; it always strips.

### 6.2 Server stripping (pure JS, no new dependency — ADR-013)
| Format | Removed | Kept |
|---|---|---|
| JPEG | APP1 (Exif, XMP), APP13 (IPTC/Photoshop), APP3–APP15, COM segments | SOI, APP0 (JFIF), APP2 ICC profile, image data. If the original EXIF had an Orientation ≠ 1, a newly built minimal EXIF segment containing **only** the Orientation tag is inserted, so photos don't display rotated |
| PNG | `eXIf`, `tEXt`, `zTXt`, `iTXt`, `tIME` chunks | Critical chunks, `iCCP`, `gAMA`, `sRGB`, `pHYs` |
| WebP | `EXIF`, `XMP ` chunks; corresponding VP8X flags cleared | Image chunks, `ICCP` |
| HEIC/HEIF | **Rejected in v1 (C7)** with `422 UNSUPPORTED_IMAGE_FORMAT`: "HEIC photos aren't supported yet. Please upload JPEG, PNG or WebP — on iPhone, choose 'Most Compatible' in Camera settings or upload a screenshot." | — |
| PDF | **Not accepted in v1** — see §6.3 | — |

Fail closed: if parsing fails or the post-strip verification still finds EXIF/XMP/GPS markers, the upload is rejected with `422 RECEIPT_UNREADABLE`. Tests use fixture images containing GPS coordinates and assert none survive (testing strategy §2.3).

### 6.3 PDF receipts — not supported in v1 (F1)

**Decision:** `pdf-lib` and PDF receipt support are declined for v1. The server accepts **JPEG, PNG and WebP only**; a PDF (by declared type or magic bytes `%PDF`) is rejected with `422 UNSUPPORTED_FILE_TYPE`: "PDF receipts aren't supported yet. Upload a photo or screenshot (JPEG, PNG or WebP)."

**Extensibility kept:** receipts go through a **sanitizer registry** keyed by content type:
```js
SANITIZERS = { "image/jpeg": jpegSanitizer, "image/png": pngSanitizer, "image/webp": webpSanitizer }
// each: { name, version, sanitize(buffer) -> buffer, verify(buffer) -> true | throws }
```
The upload allow-list is derived from the registry, and stored files record `sanitizer: { name, version }`. Adding PDF later means adding one registry entry that meets the same contract (sanitize + independent verify + fail closed), plus a new ADR. The C6 requirements (metadata removed where safely possible, reject if unverifiable, reject active content) remain the acceptance criteria for any future PDF sanitizer (ADR-018).

### 6.4 Storage and access
- Bucket `splitReceipts`; files reachable only via the expense route after access checks (former members only for expenses they were involved in).
- Responses: stored content type from the allow-list, `nosniff`, `Content-Disposition: inline` for images only, `Cache-Control: private, no-store`.
- Limits: 5 per expense, 5 MB each, per-user quota 100 MB.
- *(Phase 3)* The file type is decided by the bytes (signature + full structural parse), never by the extension or declared type alone; the declared type must agree with the detected one. Only sanitized and verified bytes are written to GridFS. A file is served only if it is `attached`, belongs to the requested expense **and** group, and is listed on that expense; pending and removed files are never served. The quota is a per-user counter changed inside the attach/remove transaction (no check-then-write race). Uploads and removals require an `Idempotency-Key` (financial rules CC-12).

---

### 6.5 Pixel decoding and re-encoding (ADR-021)
Every upload is fully decoded and re-encoded with `sharp` (libvips) after the structural pre-filter (§6.2). **Only the re-encoded output is stored.** The original bytes are never written to storage.

| Step | Rule |
|---|---|
| Pre-filter | Byte-detected type = declared type; structural sanitize + verify; size caps (≤ 16384 px per side, ≤ 50 MP) — header bombs are refused here, before any decoder runs |
| Decode | `limitInputPixels: 50_000_000` (checked from the header before pixels are allocated — the second layer), `failOn: "warning"` (truncated or corrupt data is refused), first frame only, 20 s timeout, libvips cache off, 1 libvips thread per image |
| Transform | EXIF orientation applied to the pixels; longest side scaled to ≤ 4000 px, never enlarged |
| Encode | JPEG → JPEG (q 85), WebP → JPEG (flattened on white), PNG → PNG. No metadata is written (no EXIF/GPS, XMP, IPTC, ICC, comments) |
| Verify | The output must pass the structural verifier of its type and be ≤ 5 MB |

Failures:
- Corrupt, malformed or unsupported input → `422` (`RECEIPT_UNREADABLE`, `UNSUPPORTED_FILE_TYPE`, `UNSUPPORTED_IMAGE_FORMAT`, or `IMAGE_TOO_LARGE` from the decoder's own limit).
- Decoder busy → `503 TRY_AGAIN`. This doesn't consume the Idempotency-Key.

Decoding happens **before** anything is written to GridFS. A failed decode therefore never leaves a pending or accessible file, and the quota is unchanged.

**Decode concurrency.** Each process has a semaphore with `slots = clamp(⌊(memory ÷ 4) ÷ processes ÷ 320 MB⌋, 1, CPUs)`. It allows a budget of 320 MB per decode (a 50 MP RGBA frame is 200 MB, plus the resize and output buffers), and receipts may use at most a quarter of the machine's memory. Waiting uploads go into a bounded queue (8); beyond that the server answers 503. Configuration: deployment guide §3.

**Residual risk.**
- libvips itself is native code. Its security fixes arrive through `sharp` releases, so `sharp` must be kept updated (deployment guide §5).
- Uploads stay behind `SPLIT_RECEIPT_UPLOADS_ENABLED` / `VITE_SPLIT_RECEIPT_UPLOADS_ENABLED`, which are off by default. Production enables them only by an explicit operator decision.

## 7. Rate limits (per authenticated user unless noted)

| Endpoint group | Limit |
|---|---|
| Financial writes | 60 / min |
| Split preview (`POST /preview`) | 120 / min |
| Group/member changes | 30 / min |
| Receipt uploads | 20 / 10 min |
| Invite preview/accept | 20 / 15 min per IP |
| Reports/export | 20 / min |
| Dashboard summary | 120 / min |

---

## 8. Privacy

- Only members (and former members, filtered) see a group; application admins don't.
- Main-dashboard card is controlled by the user's own preference (visible / masked) — decision 9.
- Notifications and emails mention only the recipient's involvement.
- Logs exclude names/amounts except reconciliation reports.
- Immutable records hold no names/emails; anonymization on account deletion.

---

## 9. Security tests (see testing strategy)

401/403/404 matrix for every route and access level (active, former, outsider, app admin) · cross-group id substitution · parallel duplicate submissions across two app instances → one record · parallel confirm → one ledger entry · receiver-only confirm (owner/admin/recorder refused) · no state ever auto-confirms (time-travel test) · immutable records reject updates · malformed money → 4xx, never 500 · spoofed MIME rejected · GPS fixtures stripped · HEIC rejected · anonymization leaves no name/email in any `split_*` collection.
