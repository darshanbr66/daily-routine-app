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

---

## 2. Endpoint index

| Method | Path | Purpose | Access | Phase |
|---|---|---|---|---|
| POST | `/preview` | Compute a split without saving | member | 1 |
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
| PUT | `/groups/:groupId/expenses/:expenseId` | Edit (`version`) | creator (while active), owner, admin — also when the creator has left (C12) | 3 |
| DELETE | `/groups/:groupId/expenses/:expenseId?version=N` | Soft delete | same | 3 |
| POST | `/groups/:groupId/expenses/:expenseId/restore` | Restore | same | 3 |
| GET | `/groups/:groupId/expenses/:expenseId/revisions` | Permanent history | member / former (if involved) | 3 |
| POST | `/groups/:groupId/expenses/:expenseId/flag` · `/resolve-flag` | Dispute flag | involved member / creator, admin | 5 |
| POST · GET · DELETE | `/groups/:groupId/expenses/:expenseId/receipts[/:fileId]` | Receipts | member (upload: creator, payer, admin); former if involved (read) | 3 |
| GET/POST/PUT/DELETE | `/personal/expenses[/:id]` | Personal expenses | owner | 3 |
| GET | `/groups/:groupId/balances` | Ledger balances + who owes whom | member / former (own only) | 4 |
| GET | `/balances` | Overall per person | user | 4 |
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

**201** → expense + `balances` (ledger-derived, with `asOfSequence`).

### 3.5 `PUT /groups/:groupId/expenses/:expenseId`
Headers: `Idempotency-Key`. Body: create body + `"version": 3` + optional `"reason": "Corrected tip"`. Full replacement of editable fields. Allowed for the creator and group owner/admins.

### 3.6 `GET /groups/:groupId/balances`
```json
{ "data": {
  "currency": "INR", "asOfSequence": 214, "source": "ledger", "simplified": true,
  "balances": [ { "memberId": "A", "balanceMinor": 60000 }, { "memberId": "C", "balanceMinor": -60000 } ],
  "debts": [ { "fromMemberId": "C", "toMemberId": "A", "amountMinor": 60000, "pendingMinor": 20000 } ],
  "pendingSettlements": [ { "id": "…", "fromMemberId": "C", "toMemberId": "A", "amountMinor": 20000, "status": "pending", "recordedAt": "…" } ] } }
```
Balances here are computed from the ledger (the group header may show the cache; both carry `asOfSequence`). `pendingMinor` is informational and never subtracted from balances. `?view=pairwise` forces non-simplified debts.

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
`{ "toMemberId": "M7" }` + `Idempotency-Key`. Caller must be the owner; target must be an active, registered (not placeholder, not anonymized) member → target becomes `owner`, previous owner becomes `admin`; activity recorded and target notified. Not a financial operation (no ledger entry).

### 3.12 `GET /dashboard/summary` (main dashboard card)
```json
{ "data": { "visible": true, "masked": false, "currency": "INR",
  "youOweMinor": 45000, "youAreOwedMinor": 125000, "netMinor": 80000,
  "thisMonthMyShareMinor": 2345000, "pendingConfirmations": 1 } }
```
If `visible` is false the endpoint returns `{ "visible": false }` only. If `maskAmounts` is true, amounts are still returned (the user is the owner of the data) and the card hides them until tapped — masking is a shoulder-surfing control, not access control.

### 3.13 `GET /reports/spending`
`?from&to&groupBy=category|month|group&scope=all|personal|group&groupId` → `{ totalMinor, buckets[] }`; Σ buckets = total = Σ listed expenses.

### 3.14 Receipts
`multipart/form-data`, field `file`; **JPEG, PNG and WebP only** (F1). HEIC/HEIF → `422 UNSUPPORTED_IMAGE_FORMAT`; PDF and other types → `422 UNSUPPORTED_FILE_TYPE`; both responses list the supported formats. Max 5 MB; max 5 per expense. Metadata is removed and verified before storage; unverifiable files → `422 RECEIPT_UNREADABLE`. Downloads: `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`.

---

## 4. Versioning

All endpoints under `/api/v1/split`. Breaking changes allowed until v1 launch; afterwards additive only. Clients ignore unknown fields.
