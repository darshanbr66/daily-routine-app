# Split & Settle — API Specification

**Status:** Revision 4 — final (D1–D10, C1–C14, F1–F4) · **Base path:** `/api/v1/split` · **Auth:** `Authorization: Bearer <access token>` (existing `authenticate` middleware) on every endpoint unless marked public.
**Related:** [Financial rules](split-settle-financial-rules.md) · [Backend architecture](split-settle-backend-architecture.md)

---

## 1. Conventions

| Topic | Rule |
|---|---|
| Envelope | `{ "success": true, "data": … }` (+ `nextCursor` for lists). Errors: `{ "success": false, "code", "message", "details"? }` |
| Money | Integers in minor units, fields end in `Minor`. Percentages in `bps` (10000 = 100%). Shares in `shareUnits` (100 = 1 share; 150 = 1.5). Never floats or strings. |
| Currency | Every money-bearing object includes `currency`. v1 accepts only `"INR"`; other registry codes → `422 CURRENCY_NOT_ENABLED`. |
| Dates | `"YYYY-MM-DD"` for expense/settlement dates; ISO 8601 UTC timestamps. |
| IDs | 24-hex strings. Money endpoints use **memberId**, not userId. |
| Idempotency | **Every financial mutation requires the header `Idempotency-Key`** (8–100 chars `[A-Za-z0-9_-]`, UUID v4 recommended; generated once per user action and reused on retries). Missing → `400 IDEMPOTENCY_KEY_REQUIRED`. Replay → original resource (current state), `200`, header `Idempotent-Replayed: true`. Same key, different request → `422 IDEMPOTENCY_KEY_REUSED`. Applies to: group and personal expense create/edit/delete/restore, settlement record/confirm/reject/cancel/reversal/waiver/remind, member leave/remove. **Idempotency records are permanent** (compact, hashed, no personal data), so a retry months or years later still replays instead of applying twice (financial rules CC-9). Also applies to ownership transfer. |
| Concurrency | Expense edit/delete/restore send `version`; stale → `409 EXPENSE_CONFLICT` with `details.current`. |
| Pagination | `?limit=20&cursor=<opaque>`, max 50. |
| Access | Non-members (including app admins) → `404`. Former members — left **or removed** — → read-only subset (§3.10); any write → `403 READ_ONLY_FORMER_MEMBER`. |
| Rate limits | Security doc §7. |

### Error codes

| HTTP | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR`, `IDEMPOTENCY_KEY_REQUIRED` | Shape/type errors (`details.fields`) |
| 403 | `FORBIDDEN_ROLE`, `NOT_CONFIRMER`, `NOT_AUTHORIZED_CANCELLER`, `NOT_SETTLEMENT_PARTY`, `READ_ONLY_FORMER_MEMBER` | Permission |
| 404 | `NOT_FOUND` | Unknown id or no access |
| 409 | `EXPENSE_CONFLICT` | Stale version |
| 409 | `POSSIBLE_DUPLICATE` | Resend with `confirmDuplicate: true` |
| 409 | `MEMBER_HAS_BALANCE`, `MEMBER_HAS_PENDING_SETTLEMENTS` | Leave/remove/delete guards |
| 409 | `SETTLEMENT_STATE` | Transition from a non-pending state |
| 409 | `CONFIRMER_NOT_REGISTERED` | Reminder to a placeholder confirmer — use the invite instead |
| 409 | `OVERPAYMENT_CONFIRMATION_REQUIRED` | `details.outstandingMinor` |
| 409 | `REVERSAL_EXCEEDS_SETTLEMENT`, `REVERSAL_ALREADY_PENDING`, `WAIVER_EXCEEDS_DEBT` | Amount limits (financial rules §7.1) |
| 422 | `UNSUPPORTED_IMAGE_FORMAT` (HEIC/HEIF), `UNSUPPORTED_FILE_TYPE` (PDF and anything not JPEG/PNG/WebP), `RECEIPT_UNREADABLE` | Receipts (security §6) |
| 429 | `REMINDER_RATE_LIMITED`, `INVITE_EMAIL_RATE_LIMITED` | Reminder/invite limits |
| 422 | Financial validation codes (financial rules §8), `IDEMPOTENCY_KEY_REUSED`, `CURRENCY_NOT_ENABLED` | |
| 423 | `GROUP_LOCKED`, `GROUP_ARCHIVED` | Financial lock / archived |
| 503 | `TRANSACTIONS_UNAVAILABLE`, `TRY_AGAIN` | Retry with the same key |

Added in Phase 2 (groups and members):

| HTTP | Code | When |
|---|---|---|
| 404 | `INVITE_NOT_FOUND` | Invite token invalid, expired, used, revoked, or its placeholder/group no longer eligible — all identical |
| 409 | `ALREADY_MEMBER` | Adding a user who is already active; accepting an invite as a user who already has a member record in the group (active or former: `details.status`) |
| 409 | `OWNER_MUST_TRANSFER` | The owner tries to leave |
| 409 | `CURRENCY_LOCKED` | Currency change once the group has ledger entries, expenses or settlements |
| 409 | `DIRECT_GROUP_RESTRICTED` | Rename/settings/members/archive/delete/leave on a direct (two-person) group |
| 422 | `MEMBER_LIMIT_REACHED` | More than 50 active members, or more than 100 member records (active + former) |
| 422 | `MEMBER_NOT_ELIGIBLE` | Role/name change of a former member; placeholder as admin or owner; rename of a registered member; invite for a non-placeholder; transfer to a placeholder/self |
| 422 | `USER_NOT_AVAILABLE` | Adding a user whose account doesn't exist or is blocked/inactive |
| 422 | `DUPLICATE_MEMBER` | The same user twice in `POST /groups` `members` (or the creator) |
| 423 | `GROUP_LOCKED` | Also returned when a leave/remove/delete guard finds cache drift: the group is locked first (CC-8) |
| 429 | `RATE_LIMITED` | Group/member change or invite limits (security §7) |
| 500 | `INTERNAL_ERROR` | Generic; details only in the server log (`[split]`) |

---

## 2. Endpoint index

| Method | Path | Purpose | Access | Phase |
|---|---|---|---|---|
| POST | `/preview` | Compute a split without saving (server engine; the client never calculates splits — ADR-011) | member | 3 |
| GET | `/groups?include=former` | My groups (+ former memberships) | user | 2 |
| POST | `/groups` | Create group | user | 2 |
| GET | `/groups/:groupId` | Details, members, balances | member / former (filtered) | 2 |
| PATCH | `/groups/:groupId` | Rename / settings | owner, admin | 2 |
| POST | `/groups/:groupId/archive` · `/unarchive` | Archive | owner, admin | 2 |
| DELETE | `/groups/:groupId` | Delete (all ledger balances zero, no pending) | owner | 2 |
| POST | `/groups/:groupId/members` | Add registered user or placeholder | owner, admin, member if allowed | 2 |
| PATCH | `/groups/:groupId/members/:memberId` | Role / rename placeholder | owner, admin | 2 |
| DELETE | `/groups/:groupId/members/:memberId` | Remove (zero balance, no pending) | owner, admin | 2 |
| POST | `/groups/:groupId/leave` | Leave | member | 2 |
| POST | `/groups/:groupId/members/:memberId/invite` · DELETE | Create / revoke invite | owner, admin | 2 |
| POST | `/groups/:groupId/members/:memberId/invite/email` | Email the invite to the placeholder's stored address (explicit action; 1/24 h, 3 per invite) | any active member | 5 |
| GET | `/invites/:token` | Invite preview | public | 2 |
| POST | `/invites/:token/accept` | Link placeholder | signed-in user | 2 |
| POST | `/direct` | Get/create direct group with a user | user | 2 |
| GET | `/groups/:groupId/expenses` | List | member / former (filtered) | 3 |
| POST | `/groups/:groupId/expenses` | Create | member | 3 |
| GET | `/groups/:groupId/expenses/:expenseId` | Detail | member / former (if involved) | 3 |
| PUT | `/groups/:groupId/expenses/:expenseId` | Edit (`version`) | any active member, whoever created it (ADR-024) | 3 |
| DELETE | `/groups/:groupId/expenses/:expenseId?version=N` | Soft delete | same | 3 |
| POST | `/groups/:groupId/expenses/:expenseId/restore` | Restore | same | 3 |
| GET | `/groups/:groupId/expenses/:expenseId/revisions` | Permanent history | member / former (if involved) | 3 |
| POST | `/groups/:groupId/expenses/:expenseId/flag` · `/resolve-flag` | Dispute flag | flag: involved member · resolve: any active member (ADR-024) | 5 |
| POST · GET · DELETE | `/groups/:groupId/expenses/:expenseId/receipts[/:fileId]` | Receipts | any active member (upload and remove, ADR-024); former if involved (read) | 3 |
| GET/POST/PUT/DELETE | `/personal/expenses[/:id]` | Personal expenses | owner | 3 |
| GET | `/groups/:groupId/balances` | Ledger balances, suggested payments, pairwise balance breakdown | member / former (own only) | 4 |
| GET | `/groups/:groupId/balances/:memberId` | One member's balance, pairwise rows and ledger history | member (any) / former (self only) | 4 |
| GET | `/balances` | Overall per person | user | 7 (moved from 4, P11) |
| GET | `/groups/:groupId/settlements` | List | member / former (own only) | 5 |
| POST | `/groups/:groupId/settlements` | Record (pending) | member | 5 |
| POST | `/groups/:groupId/waivers` | Forgive (as creditor) or ask to forgive (as debtor) | creditor or debtor of the pair | 5 |
| POST | `/groups/:groupId/transfer-ownership` | Make another active registered member the owner | owner | 2 |
| POST | `/groups/:groupId/settlements/:id/confirm` | Confirm | `confirmerMember` | 5 |
| POST | `/groups/:groupId/settlements/:id/reject` | Reject (reason) | `confirmerMember` | 5 |
| POST | `/groups/:groupId/settlements/:id/cancel` | Cancel (reason) | payment: recorder or ledger payer · waiver: recorder · reversal: requester | 5 |
| POST | `/groups/:groupId/settlements/:id/remind` | Send a reminder to the confirmer | recorder, payer, requester | 5 |
| POST | `/groups/:groupId/settlements/:id/reversal` | Request reversal of a confirmed settlement | P or R of the original, both active | 5 |
| GET | `/groups/:groupId/settlements/:id/transitions` | Audit trail | member / former (if party) | 5 |
| GET | `/settlements/pending` | Awaiting my confirmation / I recorded | user | 5 |
| GET | `/groups/:groupId/activity` | Feed | member / former (filtered) | 6 |
| GET | `/activity` | My activity | user | 6 |
| GET · POST | `/notifications` · `/notifications/read` | In-app notifications | user | 6 |
| GET · PATCH | `/preferences` | Dashboard card visibility/masking; email opt-ins | user | 6–7 |
| GET | `/account/deletion-check` | Blockers to account deletion with resolution links (financial rules §11.9–11.10) | user | 6 |
| GET | `/dashboard/summary` | Compact card for the main dashboard | user | 7 |
| GET | `/dashboard` | Module home data | user | 7 |
| GET | `/reports/spending` | Analytics | user | 7 |
| GET | `/reports/export` | CSV export | user | 8 |

There are **no** endpoints for application administrators (decision 3), for locking/unlocking groups, or for editing ledger/history records.

---

## 3. Selected endpoint details

### 3.1 `POST /preview`
```json
{ "groupId": "…", "amountMinor": 100000, "currency": "INR",
  "payers": [{ "memberId": "A", "paidMinor": 100000 }],
  "splitMethod": "shares",
  "splitInput": { "shares": [ { "memberId": "A", "shareUnits": 150 }, { "memberId": "B", "shareUnits": 100 }, { "memberId": "C", "shareUnits": 50 } ] } }
```
→ `shares` A 50000, B 33333, C 16667; `nets`; `warnings`.

### 3.2 `POST /groups`
```json
{ "name": "Goa trip", "type": "trip", "icon": "🏖️", "color": "teal", "currency": "INR",
  "settings": { "simplifyDebts": true, "membersCanAddMembers": true },
  "members": [ { "userId": "66a…" }, { "displayName": "Ravi", "email": "ravi@example.com" } ] }
```

### 3.3 `GET /groups/:groupId` (active member)
```json
{ "data": {
  "id": "…", "name": "Goa trip", "currency": "INR", "status": "active",
  "financialLock": { "locked": false },
  "access": "active",
  "me": { "memberId": "M1", "role": "owner", "balanceMinor": 125000 },
  "members": [ { "id": "M1", "userId": "U1", "displayName": "Asha", "role": "owner", "status": "active",
                 "isPlaceholder": false, "isAnonymized": false, "balanceMinor": 125000 } ],
  "balancesAsOfSequence": 214,
  "totals": { "groupSpendMinor": 4520000, "expenseCount": 37 } } }
```
When locked: `"financialLock": { "locked": true, "message": "Balances are being verified. Changes are paused." }` (no internal reason).

### 3.4 `POST /groups/:groupId/expenses`
Headers: `Idempotency-Key: 3f6c1a7e-…`
```json
{
  "description": "Dinner", "category": "food", "expenseDate": "2026-12-05", "notes": "",
  "currency": "INR", "amountMinor": 141250,
  "payers": [ { "memberId": "A", "paidMinor": 141250 } ],
  "splitMethod": "itemized",
  "splitInput": {
    "items": [
      { "label": "Pizza", "amountMinor": 60000, "consumers": [ { "memberId": "A" }, { "memberId": "B" } ] },
      { "label": "Pasta", "amountMinor": 35000, "consumers": [ { "memberId": "C" } ] },
      { "label": "Drinks", "amountMinor": 30000, "consumers": [ { "memberId": "A" }, { "memberId": "B" }, { "memberId": "C" } ] }
    ],
    "adjustments": { "taxMinor": 6250, "serviceMinor": 0, "tipMinor": 10000, "discountMinor": 0 }
  },
  "clientShares": [ { "memberId": "A", "shareMinor": 45200 }, { "memberId": "B", "shareMinor": 45200 }, { "memberId": "C", "shareMinor": 50850 } ],
  "confirmDuplicate": false
}
```

| Method | `splitInput` |
|---|---|
| equal | `{ participants: [memberId] }` |
| exact | `{ exact: [{ memberId, amountMinor }] }` |
| percentage | `{ percent: [{ memberId, bps }] }` |
| shares | `{ shares: [{ memberId, shareUnits }] }` — 1–100000 (0.01–1000 shares) |
| itemized | `{ items: [{ label, amountMinor, consumers: [{ memberId, shareUnits? }] }], adjustments }` (≤ 100 items) |

Every included participant must get ≥ 1 paisa, or the request fails with `422 AMOUNT_TOO_SMALL_FOR_PARTICIPANTS` and `details: { amountMinor, participantCount, zeroShareMemberIds, minimumAmountMinor? }` (financial rules §3.0). Itemized tax, service, tip and discount are combined and shared in proportion to item subtotals; the response's `details.members[]` (`subtotalMinor`, `adjustmentMinor`, `shareMinor`) is what the UI shows (financial rules §3.5 IP-1–IP-6).

**201** → expense + `balances` (ledger-derived, with `asOfSequence`).

### 3.5 `PUT /groups/:groupId/expenses/:expenseId`
Headers: `Idempotency-Key`. Body: create body + `"version": 3` + optional `"reason": "Corrected tip"`. Full replacement of editable fields. Allowed for every active member of the group (ADR-024); delete and restore likewise. `permissions.canEdit` is `true` for every active member while the group is active.

### 3.6 `GET /groups/:groupId/balances`
```json
{ "data": {
  "currency": "INR", "asOfSequence": 214, "source": "ledger", "simplified": true,
  "balances": [ { "memberId": "A", "balanceMinor": 60000 }, { "memberId": "C", "balanceMinor": -60000 } ],
  "debts": [ { "fromMemberId": "C", "toMemberId": "A", "amountMinor": 60000, "pendingMinor": 20000 } ],
  "pendingSettlements": [ { "id": "…", "fromMemberId": "C", "toMemberId": "A", "amountMinor": 20000, "status": "pending", "recordedAt": "…" } ] } }
```
Balances here are computed from the ledger (the group header may show the cache; both carry `asOfSequence`). `pendingMinor` is informational and never subtracted from balances. `?view=pairwise` forces non-simplified debts.

*(Phase 4 — approved, supersedes the example above; phase-4 plan §6.)* The cache is never shown anywhere. The response is:
```json
{ "currency": "INR", "asOfSequence": 214, "source": "ledger", "balanceStatus": "verified",
  "reconciliation": { "state": "verified", "lastReconciledAt": "…" },
  "financialLock": { "locked": false },
  "balances": [ { "memberId": "A", "status": "active", "balanceMinor": 60000, "direction": "owed" } ],
  "suggestedPayments": [ { "fromMemberId": "C", "toMemberId": "A", "amountMinor": 60000 } ],
  "pairwiseBreakdown": [ { "fromMemberId": "C", "toMemberId": "A", "amountMinor": 60000, "involvesFormerMember": false } ],
  "defaultView": "suggested", "pendingSettlements": [] }
```
- `debts` is replaced by `suggestedPayments` (simplification, financial rules §6) and `pairwiseBreakdown` (§5.4); neither is a debt record or a payment. `defaultView` follows `settings.simplifyDebts`; `?view=suggested|pairwise` only changes `defaultView`. `reconciliation.state` ∈ `verified | checking | under_review`. `pendingSettlements` stays empty until Phase 5.
- `direction` ∈ `owed | owes | settled`. Zero-balance former members never appear in `suggestedPayments`; they may appear in `pairwiseBreakdown` with `involvesFormerMember: true`.
- Former members receive only their own `balances` row and empty lists.
- **Locked or unverified group:** `balanceStatus: "locked" | "unverified"`, every amount and `direction` `null`, lists empty, `financialLock: { "locked": true, "message", "reference": "R-7KQ2-M9XD", "since": "2026-12-08" }`.

`GET /groups/:groupId/balances/:memberId?cursor=…` → `{ memberId, status, balanceMinor, direction, pairwiseBreakdown, history: [{ sequence, kind, expenseId, description, deltaMinor, runningBalanceMinor, createdAt }], nextCursor, asOfSequence, balanceStatus }` (20 history rows per page). Former members may request only themselves (others → 404). Redacted the same way while locked.

### 3.7 `POST /groups/:groupId/settlements` (payment)
Headers: `Idempotency-Key`.
```json
{ "fromMemberId": "C", "toMemberId": "A", "amountMinor": 40000, "currency": "INR",
  "method": "upi", "reference": "UPI 4321", "note": "", "settledOn": "2026-12-06",
  "allowOverpayment": false, "confirmNow": false }
```
**201** → `kind: "payment"`, `status: "pending"`, `confirmerMemberId: "A"` (the receiver). `confirmNow: true` is accepted only when the caller is the confirmer (else `403 NOT_CONFIRMER`); the response is then `status: "confirmed"` with two transitions. If the confirmer is a placeholder, the response includes `"confirmerCanConfirm": false` and the UI offers invite actions (C2).

`POST /groups/:groupId/waivers` (F4)
```json
{ "debtorMemberId": "S", "creditorMemberId": "P", "amountMinor": 25000, "currency": "INR",
  "note": "Forgiven before I close my account", "confirmNow": true }
```
- Caller must be the creditor (forgive) or the debtor (ask to forgive); otherwise `403 NOT_SETTLEMENT_PARTY`.
- Stored as `kind: "waiver"`, ledger payer = debtor, ledger receiver = creditor, `confirmerMemberId` = **creditor** in both cases.
- `confirmNow: true` only when the caller is the creditor; a debtor's request is always `pending` until the creditor confirms.
- Amount ≤ the debtor→creditor outstanding debt at creation and at confirmation (`409 WAIVER_EXCEEDS_DEBT`); never an overpayment.
- On confirmation a `waiver` ledger entry is posted; request/record, every transition and the ledger entry are permanent history.

### 3.8 Settlement transitions

| Endpoint | Body | From | Caller | Errors |
|---|---|---|---|---|
| `…/confirm` | `{ allowOverpayment? }` | pending | `confirmerMember` | `403 NOT_CONFIRMER`, `409 SETTLEMENT_STATE`, limit re-check codes |
| `…/reject` | `{ reason }` (3–300) | pending | `confirmerMember` | same |
| `…/cancel` | `{ reason }` (3–300) | pending | payment: recorder or ledger payer · waiver: recorder · reversal: requester | `403 NOT_AUTHORIZED_CANCELLER` |
| `…/reversal` | `{ amountMinor, reason }` | original is **confirmed** | P or R of the original (both active) | `403 NOT_SETTLEMENT_PARTY`, `409 REVERSAL_EXCEEDS_SETTLEMENT`, `409 REVERSAL_ALREADY_PENDING`, `422 MEMBER_INACTIVE` |
| `…/remind` | `{}` | pending | recorder, payer, requester | `429 REMINDER_RATE_LIMITED` (1/24 h, 10 total); confirmer placeholder → `409 CONFIRMER_NOT_REGISTERED` (use invite) |

A reversal (of a confirmed payment or waiver) creates a **new** settlement: `kind: "reversal"`, `reversesId`, `fromMemberId` (ledger payer) = the original's ledger receiver, `toMemberId` (ledger receiver) = the original's ledger payer, `requestedByMemberId`, `confirmerMemberId` = the counterparty of the requester (role table: financial rules §7.1). Reversing a reversal → `409 SETTLEMENT_STATE`.

All require `Idempotency-Key`; wrong state → `409 SETTLEMENT_STATE { currentStatus }`. No endpoint, job or role can confirm or cancel on behalf of the authorized member, and nothing expires.

### 3.9 `GET /groups/:groupId/settlements/:id/transitions`
```json
{ "data": [ { "from": null, "to": "pending", "actorMemberId": "C", "capacity": "recorder", "at": "…" },
            { "from": "pending", "to": "confirmed", "actorMemberId": "A", "capacity": "confirmer", "at": "…", "ledgerSequence": 215 } ],
  "reminders": { "count": 2, "lastSentAt": "…" } }
```

### 3.10 Former-member read-only access
For `access: "former"` the server returns only:
- group name, icon, currency, status; members as display names (no emails, no other balances);
- the former member's own ledger balance history (entries that post to them), final balance (always 0 at leaving);
- expenses where they were a payer or participant (all versions, including later edits that left their amounts unchanged), with receipts;
- settlements where they were payer, receiver, requester or confirmer, with transitions;
- activity records whose `involvedMembers` include them.
Everything else → 404. All writes → `403 READ_ONLY_FORMER_MEMBER`. Anonymized members have no access.

### 3.11 `GET /preferences` · `PATCH /preferences`
```json
{ "dashboardCard": { "visible": true, "maskAmounts": false },
  "email": { "settlementConfirmations": false, "reminders": false } }
```

Defaults when no preferences exist: card visible, amounts not masked (C4); all emails **off** — opt-in (C14). In-app notifications are always on.

### 3.11a `GET /account/deletion-check`
```json
{ "data": { "canDelete": false, "blockers": [
  { "type": "balance", "groupId": "…", "groupName": "Flat", "balanceMinor": -45000, "currency": "INR" },
  { "type": "pending_settlement", "groupId": "…", "settlementId": "…", "role": "confirmer" },
  { "type": "group_owner", "groupId": "…" },
  { "type": "group_locked", "groupId": "…" } ] } }
```
Each blocker also carries `"explanation"` (plain-language text for the blocker screen) and `"actions"` (e.g. `["record_payment","forgive","request_waiver"]`, `["confirm","reject"]`, `["cancel","remind"]`, `["transfer_ownership","archive_group"]`, `[]` for a locked group). The future account-deletion flow must call this and refuse deletion while `canDelete` is false. There is no override parameter (F3).

### 3.11b `POST /groups/:groupId/transfer-ownership`
`{ "toMemberId": "M7" }` + `Idempotency-Key`. Caller must be the owner; target must be an active, registered (not placeholder, not anonymized) member → target becomes `owner`, previous owner becomes `admin`; activity recorded and target notified. Not a financial operation (no ledger entry), so it is allowed while the group is financially locked (FL-2). *(Phase 2: the notification arrives with Phase 6.)*

### 3.11c Phase 2 implementation notes (groups, members, invites)
- **Feature flag.** The whole `/api/v1/split` router answers 404 unless `SPLIT_SETTLE_ENABLED=true` (read per request).
- **`POST /groups`.** Body fields are whitelisted (unknown → `400`); `type` may not be `direct`; `currency` defaults to `INR`; the creator becomes `owner`; `members` may hold up to 49 entries of `{ "userId" }` or `{ "displayName", "email"? }`. `Idempotency-Key` is optional here and honoured when sent (replay → `200`, `Idempotent-Replayed: true`). → `201` with the §3.3 view.
- **`GET /groups/:groupId`** (active) also returns `type`, `icon`, `color`, `settings`, `createdAt`, per-member `joinedAt`/`leftAt`/`isMe`, a placeholder's `email` (owner/admin viewers only; registered users' emails are never returned) and `permissions` `{ canEditGroup, canAddMembers, canManageMembers, canTransferOwnership, canArchive, canDelete, canLeave }` for the UI. `totals` arrives with expenses in Phase 3. The former-member view (§3.10) returns `{ id, name, icon, color, currency, status, financialLock, access: "former", me: { memberId, status, balanceMinor, leftAt }, members: [{ id, displayName }] }`, listing only members who joined before the caller left.
- **`GET /groups`** returns summaries `{ id, name, type, icon, color, currency, status, access, myRole, memberCount, myBalanceMinor, financialLock, updatedAt }`; direct groups are not listed.
- **`PATCH /groups/:groupId`**: `name`, `type`, `icon`, `color`, `currency`, `settings.{simplifyDebts,membersCanAddMembers}`. A currency change is a financial operation (respects the lock) and is refused with `409 CURRENCY_LOCKED` once the group has financial activity.
- **`POST /groups/:groupId/members`** → `201`, view plus `addedMemberId`. Re-adding a former registered member **reuses the same member id** (role `member`).
- **`PATCH /groups/:groupId/members/:memberId`**: `role` (`admin` | `member`; `owner` only via transfer), and for placeholders `displayName` / `email` (`""` clears). Never on the owner or on yourself.
- **Remove / leave / transfer** need `Idempotency-Key`. The key is checked before the active-member check, so retrying a successful *leave* replays (`200`) instead of answering `403`.
- **Invites.** `POST …/invite` → `201 { token, path: "/split/invite/<token>", expiresAt }` with `Cache-Control: no-store`; the token is returned once (only its SHA-256 is stored); a new invite revokes the member's earlier open ones. `DELETE …/invite` → `{ revoked: <count> }`. `GET /invites/:token` (public) → `{ groupName, groupIcon, groupColor, inviterName, placeholderName, expiresAt }`. `POST /invites/:token/accept` links the placeholder to the caller (same member id, display name from the account, placeholder email cleared) → the group view.
- **Direct groups.** `POST /direct { userId }` → `201` (created) or `200` (existing) with the group view; both members have role `member`; group/membership changes answer `409 DIRECT_GROUP_RESTRICTED`.
- **Archived groups** refuse every change except unarchive and delete with `423 GROUP_ARCHIVED`.

### 3.12 `GET /dashboard/summary` (main dashboard card)
```json
{ "data": { "visible": true, "masked": false, "currency": "INR",
  "youOweMinor": 45000, "youAreOwedMinor": 125000, "netMinor": 80000,
  "thisMonthMyShareMinor": 2345000, "pendingConfirmations": 1 } }
```
If `visible` is false the endpoint returns `{ "visible": false }` only. If `maskAmounts` is true, amounts are still returned (the user is the owner of the data) and the card hides them until tapped — masking is a shoulder-surfing control, not access control.

### 3.13 `GET /reports/spending`
`?from&to&groupBy=category|month|group&scope=all|personal|group&groupId` → `{ totalMinor, buckets[] }`; Σ buckets = total = Σ listed expenses.

### 3.13a Phase 3 implementation notes (expenses, preview, receipts)
- **`POST /preview`** (active member, 120/min): `{ groupId, amountMinor, currency, payers? | payersEqually?, splitMethod, splitInput }` → `{ amountMinor, currency, payers, shares, nets, warnings, details }` from the server engine; `payersEqually: [memberId]` returns the engine's equal payer split as explicit `payers`. Engine refusals return their normal `422` codes and `details` (e.g. `differenceMinor`), which the UI shows as remainders. Nothing is stored; results are never authoritative.
- **Create/edit body:** as §3.4, with payers given either as `payers` (amounts) or as `payersEqually: [memberId]` (the server computes the equal payer split with the engine, exactly as the preview does — preview results are never sent back); `clientShares` is **optional** (compared only when sent). `confirmDuplicate` and `clientShares` are excluded from the idempotency fingerprint (financial rules CC-11). `409 POSSIBLE_DUPLICATE` → `details.duplicateOf { id, description, createdAt }`; the key isn't consumed.
- **Expense view:** `{ id, groupId, description, category, expenseDate, notes, currency, amountMinor, payers[{memberId, paidMinor}], splitMethod, splitInput, shares[{memberId, shareMinor}], details, receipts[{id, contentType, size, uploadedByMember, uploadedAt}], status, version, createdByMember, createdAt, updatedAt, deletedAt, permissions{ canEdit, canAddReceipt } }`. Create/edit/delete/restore responses add `balances { asOfSequence, members[{ memberId, balanceMinor }] }` from the ledger.
- **Edit/delete/restore:** `PUT` body + `version`; `DELETE …?version=N`; `POST …/restore { version }`. Stale → `409 EXPENSE_CONFLICT` with `details.current` (the current view). Any active member may edit, delete or restore any expense, including one whose creator left (C12, ADR-024); revisions record the actual `actorMember` (and `actorRole` at the time); there are no update or delete routes for revisions or activity.
- **List:** `GET /groups/:g/expenses?limit=20&cursor=…&includeDeleted=true` → `{ items, nextCursor }`, newest `expenseDate` first. Former members see only expenses where they are a payer or participant (also deleted ones), and their revisions and receipts.
- **Receipt upload/removal require `Idempotency-Key`** (CC-12). Upload → `201` expense view (`200` + `Idempotent-Replayed: true` on replay). Removal → `200`; a replay of a completed removal → `200`. Additional codes: `413 RECEIPT_TOO_LARGE` (> 5 MB), `409 RECEIPT_LIMIT_REACHED` (5 per expense), `409 RECEIPT_QUOTA_EXCEEDED` (100 MB per user).
- **New codes:** `EXPENSE_CONFLICT` (409), `POSSIBLE_DUPLICATE` (409), `MEMBER_NOT_IN_GROUP` / `MEMBER_INACTIVE` / `CURRENCY_MISMATCH` / `INVALID_DATE` / `INVALID_CATEGORY` (422), `EXPENSE_NOT_DELETED` (409 restore of an active expense), `EXPENSE_DELETED` (409 edit/receipt on a deleted expense).

### 3.13b Phase 3 review notes
- **Verified balances.** Every balance in group responses is computed from the ledger, at the group's `ledgerSeq`, and compared with the cache. This covers `GET /groups`, `GET /groups/:id`, every response that returns a group view, and replays.
  - **Agree:** `balanceStatus: "verified"` and the ledger figures.
  - **Disagree:** `balanceStatus: "unverified"`, `me.balanceMinor`/`members[].balanceMinor`/`myBalanceMinor` are `null`, `financialLock.locked: true`, and the group is locked (`cache_drift`).
  - Clients must not show a balance unless `balanceStatus` is `"verified"`.
  - *(Phase 4, approved — P4, R6, R7, S5, S6.)* This applies to **every** response with a balance-type figure: groups list, group views, balances endpoints, member details, expense create/edit/delete/restore responses (`balances` block, now sequence-bounded and cache-verified) and idempotent replays. **While a group is locked, `balanceStatus` is `"locked"` and every such figure is `null`, even if the cache agrees.** The `financialLock` object exposes only `locked`, `message`, `reference` (short public `publicRef`) and `since` (date) — never internal incident ids, lock reasons, database names, reviewer details or recovery information. `423 GROUP_LOCKED` bodies carry no amounts. **Recorded expenses are redacted too** (Q1, strict): every expense view (list, detail, revisions, write responses, replays, conflict details) carries `financialsHidden: true` with `amountMinor`, `payers[].paidMinor`, `shares[].shareMinor`, split-input amounts/bps/share units, item amounts, adjustments and `details` set to `null`, and `receipts: []` with `receiptCount` and `receiptsHidden: true`. Receipt downloads and `POST /preview` for a locked group answer `423 GROUP_LOCKED`. Field-by-field table: phase-4 plan §6.2.
- **Receipt uploads switch.** Uploads return `403 RECEIPT_UPLOADS_DISABLED` unless `SPLIT_RECEIPT_UPLOADS_ENABLED=true`. In that case expense views have `permissions.canAddReceipt: false`. Download and removal are unaffected. The switch is off by default.
- **Pixel decoding (ADR-021).** The stored receipt is the re-encoded image:
  - WebP uploads come back as `image/jpeg`.
  - Images are scaled to ≤ 4000 px on the longest side.
  - `size` is the size of the re-encoded image.

  Additional errors:
  - `422 RECEIPT_UNREADABLE`: pixel data is corrupt.
  - `422 IMAGE_TOO_LARGE`: more than 50 MP, when the decoder's limit is what catches it.
  - `413 RECEIPT_TOO_LARGE`: the re-encoded image is > 5 MB.
  - `503 TRY_AGAIN`: the decode queue is full. Retry with the same Idempotency-Key; the key is not consumed.

### 3.14 Receipts
`multipart/form-data`, field `file`; **JPEG, PNG and WebP only** (F1). HEIC/HEIF → `422 UNSUPPORTED_IMAGE_FORMAT`; PDF and other types → `422 UNSUPPORTED_FILE_TYPE`; both responses list the supported formats. Max 5 MB; max 5 per expense. Metadata is removed and verified before storage; unverifiable files → `422 RECEIPT_UNREADABLE`. Downloads: `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`.

---

### 3.15 Phase 5–7 implementation notes
- **Settlements.** Every write passes the financial gate (`423 GROUP_LOCKED` while locked, ADR-025). Views: `{ id, kind, status, fromMemberId, toMemberId, amountMinor|null, confirmerMemberId, confirmerCanConfirm, requestedByMemberId, recordedByMemberId, reversesId, reminders, permissions { canConfirm, canReject, canCancel, canRequestReversal, canRemind }, financialsHidden }`. `GET …/settlements/:id` adds `reversibleMinor` and `reversalPending` for a confirmed payment or waiver. Codes: `NOT_CONFIRMER`, `NOT_SETTLEMENT_PARTY`, `NOT_AUTHORIZED_CANCELLER`, `SETTLEMENT_STATE`, `OVERPAYMENT_CONFIRMATION_REQUIRED`, `WAIVER_EXCEEDS_DEBT`, `REVERSAL_EXCEEDS_SETTLEMENT`, `REVERSAL_ALREADY_PENDING`, `SAME_MEMBER`.
- **Remind** (`POST …/remind`, Idempotency-Key): recorder, payer (payments) or requester; `429 REMINDER_TOO_SOON { nextAllowedAt }` within 24 h, `429 REMINDER_LIMIT_REACHED` after 10, `409 CONFIRMER_NOT_REGISTERED` for placeholders, `403 NOT_AUTHORIZED_REMINDER`.
- **Invite email** (`POST /groups/:groupId/members/:memberId/invite/email`) → `202 { queued, nextAllowedAt, remaining }`. Creates an additional invite (existing links stay valid). Limits per placeholder: 1 per 24 h and 3 in total across their invites (`429 INVITE_EMAIL_TOO_SOON`, `429 INVITE_EMAIL_LIMIT_REACHED`); `422 NO_EMAIL_ON_FILE`.
- **Dispute flags.** `POST …/expenses/:id/flag { reason }` (involved active member; `403 NOT_INVOLVED`, `409 ALREADY_FLAGGED`), `POST …/resolve-flag { note }` (any active member; `409 NOT_FLAGGED`). No financial effect, `version` unchanged, allowed while locked. Editing or deleting a flagged expense resolves it. Views carry `dispute` and `permissions.canFlag/canResolveFlag`.
- **`GET /settlements/pending`** → `{ awaitingMe: [...], awaitingOthers: [...] }` (settlement views + `groupName`).
- **Activity.** `GET /groups/:id/activity` and `GET /activity` → `{ items: [{ id, groupId, action, actorMemberId, text, target, amountMinor|null, fromAmountMinor|null, changedFields, currency, financialsHidden, createdAt, groupName? }], nextCursor }`. Names are resolved at read time; amounts only while the group is verified.
- **Notifications.** `GET /notifications` → `{ items: [{ id, type, groupId, groupName, settlementId, text, amountMinor|null, currency, read, createdAt }], nextCursor, unreadCount }`; `POST /notifications/read { ids } | { all: true }` (own only).
- **Deletion check** blocker types: `balance`, `balance_unverified`, `pending_settlement` (`role`: `confirmer` | `recorder` | `party`), `group_owner`, `group_locked`; each with `groupName`, `explanation`, `actions`.
- **Phase 7.** `GET /balances` → `{ people: [{ key, userId|null, name, placeholder, netMinor, groups: [{ groupId, groupName, type, netMinor }] }], youOweMinor, youAreOwedMinor, netMinor, groupsBeingChecked, groupCount }` (ADR-026); `GET /balances/people/:key`. `GET /dashboard/summary` adds `groupsBeingChecked` and `groupCount`. `GET /dashboard` = overall balances + `thisMonthMyShareMinor` + `pendingConfirmations`. `GET /reports/spending` (defaults: this month, `groupBy=category`, `scope=all`) → `{ totalMinor, buckets: [{ key, label, totalMinor, count }], items (latest 200), itemCount, groupsBeingChecked }`; totals equal the listed rows.
- **Personal expenses.** `GET /personal/expenses[?cursor&includeDeleted=true]`, `GET …/:id`, `POST` (Idempotency-Key) → `201 { expense }`, `PUT …/:id { …, version }`, `DELETE …/:id?version=`, `POST …/:id/restore { version }`; `409 EXPENSE_CONFLICT` on a stale version; other users get `404`.

## 4. Versioning

All endpoints under `/api/v1/split`. Breaking changes allowed until v1 launch; afterwards additive only. Clients ignore unknown fields.
