# Split & Settle — Product Requirements

**Status:** Revision 4 — **final**; decisions D1–D10, C1–C14 and F1–F4 incorporated (decision matrix §9) · **Module:** Split & Settle · **Host app:** Daily Routine
**Related:** [Financial rules](split-settle-financial-rules.md) · [UI/UX](split-settle-ui-ux-guidelines.md) · [Roadmap](split-settle-development-roadmap.md)

---

## 1. Purpose

Split & Settle lets a Daily Routine user track what they spend, share costs
with other people, and settle up — with figures that are always correct
to the paisa.

It is inspired by the *category* of shared-expense apps, but has its own
identity, wording and flows. We do not copy any existing product's
names, screens or visual design.

### Product principles

1. **Correct before clever.** Every rupee figure on screen can be traced
   to recorded transactions and recomputed. A wrong balance is a severity-1 bug.
2. **Mobile first.** The primary user is on a 375–430 px phone, often in
   a restaurant or a taxi. Adding an expense must take under 15 seconds.
3. **Plain language.** "You owe Priya ₹250", never "balance: −25000".
4. **Nothing silently changes.** Every financial change is visible in
   activity history, attributed to the person who made it.
5. **Fits the host app.** Same login, same look, same navigation.

---

## 2. What exists today (inspected, not assumed)

The module builds on these existing parts of the repository:

| Capability | Exists today | Where | Reuse in Split & Settle |
|---|---|---|---|
| Registration, login, JWT access + rotating refresh sessions | Yes | `server/src/services/auth.service.js`, `middleware/auth.middleware.js` | `authenticate` middleware on every route |
| Active-account check on every request (blocked users rejected) | Yes | `utils/accountStatus.js` | Automatically inherited |
| User search for autocomplete (rate-limited, min length) | Yes | `GET /api/v1/users/search` | Add-member picker |
| File uploads (multer memory storage, 10 MB, MIME allow-list) | Yes | `middleware/upload.middleware.js` | Receipt uploads (narrower allow-list) |
| GridFS file storage | Yes (bucket `noteAttachments`) | `config/gridfs.js` | Separate bucket `splitReceipts` |
| Transaction helper | Yes, with non-atomic fallback | `runAtomic` in `services/noteHistory.service.js` | **Not reused as-is**; finance requires transactions (ADR-004) |
| Append-only audit records | Yes, note-specific | `models/immutable.js` | Generalized pattern for financial audit |
| Optimistic concurrency (409 on stale revision) | Yes, for notes | `baseRevision` / `NOTE_CONFLICT` | Same pattern for expenses (`EXPENSE_CONFLICT`) |
| Email (SMTP via nodemailer) | Yes | `config/mail.js` | Optional notification emails (Phase 6) |
| Rate limiting | Yes, per-route | `express-rate-limit` | Write and search limits |
| Integration test harness | Yes | `server/test/*` (node:test, supertest, mongodb-memory-server, standalone + replset) | Finance suite on replset |
| In-app notifications | **No** | — | Built in Phase 6 |
| Email verification | **No** (field `isEmailVerified` exists, no flow sets it) | — | Affects member-invite design (see security doc) |
| Charts library | **No** | — | Small custom SVG charts (ADR-009) |
| Frontend unit tests | **No** | — | `node --test` for pure money/split code |
| Mobile bottom navigation | **No** (sidebar + slide-in sheet) | `components/layout/*` | Module-scoped bottom bar |
| Currency / money utilities | **No** | — | New `money` module (server + client) |

Frontend: React 19, Vite 8, Tailwind CSS 4, shadcn/Radix UI, React Query 5,
Redux Toolkit (auth/theme only), react-hook-form + zod, dayjs, framer-motion,
lucide-react. Backend: Express 5, Mongoose 9, CommonJS. Hosting per env
files: API on Render, client on Vercel, database on MongoDB Atlas.

---

## 3. Users and scenarios

| Persona | Scenario |
|---|---|
| **Flatmates** (3–4 people) | Rent, groceries, electricity every month; recurring bills; settle monthly |
| **Trip group** (4–12 people) | Many small expenses paid by different people, some itemized; settle once at the end |
| **Couple** | Unequal split (60/40 by income), shared + personal expenses |
| **Colleagues** | Lunch orders, itemized with tax and tip |
| **Individual** | Personal expense tracking with categories and monthly reports |

### Key jobs-to-be-done

- *"I paid for dinner; split it fairly and tell me who owes me."*
- *"How much do I owe overall, and to whom?"*
- *"Ravi paid me back ₹500 in cash; record it."*
- *"How much did I spend on food this month, counting only my share?"*
- *"Someone changed the hotel expense — what changed and who did it?"*

---

## 4. Scope

### 4.1 In scope (v1, Phases 1–7)

**Personal expenses**
- Create, edit, delete personal expenses (amount, description, category, date, notes, receipt).
- Monthly totals by category.

**Groups**
- Create groups with name, type (home, trip, couple, work, other), cover emoji/colour.
- Add members: registered users (via search) or **placeholder members** (name only, optionally email) for people without an account.
- Roles: owner, admin, member.
- Leave group / remove member — only when that member's ledger balance is exactly zero and no settlement involving them is pending.
- Former members keep **read-only** access to records that involve them (decision 2).
- Archive group (read-only); delete group only when every balance is zero.
- One-to-one ("direct") balances with a person outside any group are modelled as a two-person **direct group** created automatically (ADR-006).

**Shared expenses**
- One currency per group, fixed at creation (v1: INR only, design supports others).
- Single or **multiple payers**.
- Split methods: **equal**, **exact amounts (unequal)**, **percentage**, **shares** (fractional, e.g. 1.5 shares), **itemized**.
- Subset of members can participate (e.g. 3 of 5 had dinner).
- Category, date of expense, notes (with a warning not to enter sensitive personal information), up to 5 receipt photos — **JPEG, PNG or WebP only** (no PDF or HEIC in v1; F1, C7). Location and camera metadata are removed and verified.
- Edit, delete and restore by **any active member of the group** — equal rights over every expense; the creator, owner and admins have no extra expense rights (revised 2026-12-10, ADR-024) — with permanent revision history that names who made each change.
- Members involved in an expense can flag it as disputed.
- Live "remaining to assign" feedback; save blocked until totals match exactly.

**Balances**
- Per-group net balance of every member.
- "Who owes whom" view, with group-level **simplify debts** setting.
- Overall balance across all groups per counterpart person.

**Settlements**
- Record a payment between two members (full or partial).
- Payment method label (cash, UPI, bank transfer, other) and optional reference.
- States: **pending → confirmed / rejected / cancelled**. Every settlement needs **explicit confirmation by its confirmer** (the receiver of a payment); nothing is ever confirmed, cancelled or expired automatically (ADR-008).
- Pending, rejected and cancelled settlements never change balances.
- Reminders (manual, and automatic at 3/7/30 days) and invitations for people without an account, who must join to confirm.
- A confirmed settlement that was wrong is corrected with a reversal request, which the other party must confirm.
- **Debt waivers (F4):** creditors can forgive a debt; debtors can ask for a waiver. The creditor always confirms explicitly, and the request, confirmation and ledger entry are permanent history.

**Activity and notifications**
- Group activity feed: who added/changed/deleted/restored what, with before/after amounts.
- In-app notifications for: added to group, expense involving you, settlement awaiting your confirmation, settlement confirmed/rejected.
- Email for settlement confirmation requests and reminders is **opt-in**; in-app notifications are always on.

**Dashboard and analytics**
- Summary cards: you owe, you are owed, net, this month's spending.
- Spending by category (donut), spending over time (bar), per-group breakdown.
- Compact **Expenses summary card on the existing main dashboard**, visible by default for all users, with options to hide amounts or hide the card (decision 9, C4).
- Clear distinction between *your share* (consumption), *what you paid* (cash out) and *balance* (net position).

### 4.2 Phase 8 (advanced, after v1 is stable)
Recurring expenses · CSV export · printable statements · group spending reports · refunds as first-class
transactions · per-user custom categories · budget limits · reminders to settle ·
receipt OCR (only if it can be done without a paid dependency) · multi-currency groups.

### 4.3 Out of scope
Real money movement (no payment gateway, no UPI intents in v1) · bank/SMS import ·
loans with interest · tax/GST filing · public groups · offline-first sync.

---

## 5. Functional requirements

IDs are referenced by tests (`FR-x.y` in test names).

### FR-1 Money
- FR-1.1 All amounts are stored and transmitted as integer minor units (paise).
- FR-1.2 Amounts accepted from users have at most 2 decimal places (INR); more is a validation error, never rounded.
- FR-1.3 Maximum single expense ₹1,00,00,000.00 (1,000,000,000 paise); minimum ₹0.01.
- FR-1.4 Displayed amounts use Indian digit grouping (₹1,23,456.78).

### FR-2 Groups and members
- FR-2.1 A group has 1–50 active members (direct groups exactly 2).
- FR-2.2 Only the owner can delete or transfer ownership; owner/admin can rename, change settings, add/remove members.
- FR-2.3 Any active member can add members (setting: `membersCanAddMembers`, default true).
- FR-2.4 A member with a non-zero ledger balance or a pending settlement cannot leave or be removed.
- FR-2.5 Placeholder members can be linked to a registered user only through an invite link the user accepts while signed in.
- FR-2.6 Removed/left members stay visible in historical expenses and keep read-only access to records involving them.
- FR-2.7 Account deletion is blocked while the user has outstanding balances, pending settlements, sole ownership of a shared group or a locked group; once clear, deletion anonymizes the member's identity while preserving all financial history.
- FR-2.8 Removed members have the same read-only access as members who left.
- FR-2.9 A blocker screen explains every deletion blocker and links to its resolution workflow (payment, waiver, confirm/reject/cancel, ownership transfer or archive). There is no override.
- FR-2.10 The owner can transfer ownership to another active registered member.

### FR-3 Expenses
- FR-3.1 Required: amount, description (1–120 chars), payer(s), split method, at least one participant, date.
- FR-3.2 Sum of payer amounts must equal the expense amount exactly.
- FR-3.3 Sum of participant shares must equal the expense amount exactly.
- FR-3.4 Every participant and payer must be an active member at creation time.
- FR-3.5 Edits require the current `version`; a stale version returns 409 with the current expense.
- FR-3.5a *(revised 2026-12-10, ADR-024)* Every **active member** may create, view, edit, delete and restore any expense in the group, and add or remove its receipts. There is no creator-, owner- or admin-only expense action and no role hierarchy for expense management. Expenses show "Created by [member name]". Every change is a permanent revision and activity record holding the actual actor, action, time and the revision (before/after snapshot); these records are append-only and visible to every active member (former members: expenses that involve them). Former members and non-members cannot write; locked and archived groups refuse every expense change.
- FR-3.6 Every financial mutation carries an `Idempotency-Key`; a repeated request — even months later — returns the original result, never a second operation. The key is stored atomically with the write and retained durably.
- FR-3.7 A probable duplicate (same group, amount, payers, date, description within 10 minutes) returns a warning the user must confirm.

### FR-4 Balances
- FR-4.1 A member's group balance is the sum of their ledger postings (expenses, reversals, confirmed settlements, recovery corrections). The ledger is the source of truth; cached balances never override it.
- FR-4.2 The sum of all balances in a group is always exactly 0; any invariant or reconciliation failure locks the group for financial writes until controlled recovery.
- FR-4.3 Simplified and non-simplified views produce identical net balances.

### FR-5 Settlements
- FR-5.1 Amount > 0, payer ≠ receiver, both members of the group.
- FR-5.2 Paying more than the current debt requires explicit confirmation (`allowOverpayment: true`).
- FR-5.3 Pending settlements are shown but do not change balances until the receiver confirms.
- FR-5.4 Only the stored confirmer can confirm or reject; only the documented canceller can cancel, with a reason. No automatic confirmation, cancellation or expiry.
- FR-5.4a Reversals of confirmed settlements are requested by either party and confirmed by the other.
- FR-5.5 Settlements are never edited; confirmed ones are corrected by reversal settlements.
- FR-5.6 Every transition is recorded permanently.
- FR-5.7 Waivers: recorded by the creditor or requested by the debtor; always confirmed explicitly by the creditor; never exceed the outstanding debt; excluded from cash-flow analytics.
- FR-5.8 Reminders (manual and at 3/7/30 days) respect email preferences and never change settlement status.

### FR-6 History
- FR-6.1 Every financial change produces an immutable activity record and immutable ledger entries.
- FR-6.2 Every version of an expense is retrievable.
- FR-6.3 Immutable financial records contain no names or emails, so anonymization never rewrites history.

### FR-7 Personal expenses and analytics
- FR-7.1 Personal expenses never affect any balance.
- FR-7.2 "My spending" = personal expenses + my share of group expenses (not what I paid).
- FR-7.3 Analytics totals reconcile exactly with the underlying list for the same filters.

---

## 6. Non-functional requirements

| Area | Requirement |
|---|---|
| Correctness | Zero tolerance for paisa-level drift; invariants checked on every write |
| Performance | Group page < 1.5 s on 4G at p75 for groups ≤ 2,000 expenses; balances API < 300 ms server time |
| Mobile | Fully usable at 375 px; no horizontal scrolling; touch targets ≥ 44×44 px |
| Accessibility | WCAG 2.2 AA contrast; amounts never conveyed by colour alone; screen-reader labels on amounts |
| Privacy | Only group members see group data; application admins have no access to financial data (decision 3) |
| Availability | Writes fail closed: if a transaction can't be guaranteed, the write is refused |
| Scalability | Correct with any number of backend instances; no in-memory coordination |
| Maintainability | One developer can understand the money engine in an afternoon: pure functions, ~500 lines, fully tested |

---

## 7. Success metrics

- Time to add an equal-split expense on mobile: median < 15 s.
- Zero reconciliation failures (scheduled, inline and on-demand ledger checks; financial rules §11.2) in production.
- < 1% of expense saves rejected for split mismatch after the "remaining" indicator ships (indicates the UI prevents errors).
- 80% of settled groups use "Settle up" suggestions rather than manual amounts.

---

## 8. Glossary

| Term | Meaning |
|---|---|
| Minor units / paise | Integer amount; ₹1 = 100 paise |
| Payer | Member who paid money to the merchant for an expense |
| Participant | Member who consumed part of the expense and owes a share |
| Share | The amount a participant is responsible for |
| Net / balance | Paid − share (+ settlements). Positive = is owed money; negative = owes money |
| Settlement | A recorded movement between two members: a **payment**, a **waiver** or a **reversal** (financial rules §7.1) |
| Ledger payer / ledger receiver | The two sides of a settlement: on confirmation the ledger payer's balance rises and the ledger receiver's falls |
| Confirmer | The one member who must explicitly confirm a settlement: receiver (payment), creditor (waiver), counterparty of the requester (reversal) |
| Waiver | A creditor forgiving all or part of a debt; no money moves |
| Reversal | Undoing a confirmed payment or waiver that was recorded wrongly; both parties must agree |
| Deletion blocker | Something that prevents account deletion: balance, pending settlement, group ownership, locked group |
| Simplify debts | Re-arranging who-pays-whom to fewer payments without changing anyone's net |
| Placeholder member | Group member without an app account |
| Direct group | Hidden two-person group for one-to-one expenses |
| Ledger entry | Immutable record of how one financial event changed balances |

---

## 9. Decision matrix (final)

All product decisions are made. The only open items are the two **external dependencies** in §11.

| ID | Decision | Key rules | Where documented | Status |
|---|---|---|---|---|
| D1 / C9 | Fractional shares to 0.01 | Integer share units (1.5 → 150), 1–100 000 | Financial rules §3.4 | Final |
| D2 / C1 | Former members — left **or removed** — keep read-only access to records involving them | Same member id on re-add; anonymized → no access | Security §3.3; API §3.10 | Final |
| D3 | App admins get no financial access | No admin endpoints; operators bound by reviewed recovery | Security §3.4 | Final |
| D4 / C3 / C5 / F3 | History preserved; identity anonymized; **deletion blocked** by B1–B4; blockers resolved only through user-driven workflows; free text retained with UI warnings; **no exceptional deletion in v1** | Blocker screen; payments, waivers, confirm/reject/cancel, ownership transfer/archive; anonymization has no override | Financial rules §11.9–11.10; Security §3.7; UI/UX §3.7b | Final. The app has no deletion flow yet: Split & Settle ships the blocker check, blocker screen and self-protecting anonymization service. Exceptional deletion **waits on legal review** (§11). |
| D5 | EXIF/GPS stripped from images | Pure-JS stripper; verify; fail closed | Security §6.2 | Final |
| C6 / F1 | **No PDF receipts in v1**; `pdf-lib` declined; JPEG/PNG/WebP only | Sanitizer registry keeps PDF addable later under the C6 criteria | Security §6.3; ADR-018 | Final |
| C7 | HEIC rejected in v1 with a clear supported-formats message | — | Security §6.2; UI/UX §8 | Final |
| D6 | INR first, extensible | Currency registry | Financial rules §1.5 | Final |
| D7 / C12 | *(Superseded 2026-12-10 by ADR-024.)* Every active member edits, deletes and restores any expense, also after the creator left; all audited | Revisions and activity record the actual actor (and, internally, role at the time) | Financial rules §11.5; Security §3.2; ADR-024 | Final |
| D8 / C2 / C8 / C10 / F4 | Explicit confirmation by the stored confirmer; never auto-confirmed, auto-cancelled or expired; placeholder items pending indefinitely with invites and reminders; reversals confirmed by the requester's counterparty; **waivers approved, confirmed by the creditor** | Role table for payment / waiver / reversal; canceller rules; reminders 3/7/30 days respecting email preferences and never changing status | Financial rules §7, §11.6.2 | Final |
| D9 / C4 | Dashboard card visible by default (existing users too); hide amounts / hide card | Preference defaults when absent | UI/UX §3.7; API §3.11–3.12 | Final |
| D10 | Local MongoDB replica set for development and testing | docker-compose single-node replica set | Database §7 | Final |
| C11 / F2 | Independent second-person approval for production recovery; **production recovery disabled until a reviewer is formally designated** | Hash-bound review packet; designation record; no bypass | Financial rules §11.8; ADR-019 | Final. Activation **waits on reviewer designation** (§11). |
| C13 | Permanent duplicate protection; compact records | Hashed `_id`, fingerprint, result ref (~100 bytes); never deleted; no personal data | Financial rules CC-9/CC-10; Database §3.7; ADR-015 | Final |
| C14 | Payment-confirmation and reminder emails opt-in; in-app always | Preferences checked at send time | API §3.11; Backend §6.10 | Final. In-app notifications appear while the app is open (no push channel in the host app). |

## 10. Decision log

| # | Decision | Date |
|---|---|---|
| D1–D10 | Architecture review decisions (fractional shares, former-member access, no admin access, anonymization, EXIF stripping, INR first, edit permissions, explicit receiver confirmation, dashboard card, local replica set) | 2026-12-07 |
| C1–C14 | Clarifications (removed members, placeholder pending, deletion blocking, card default, free text, PDF criteria, HEIC, no auto-cancel, 0.01 shares, reversal roles, second-person review, admin edits after creator left, durable deduplication, email opt-in) | 2026-12-07 |
| F1 | Decline `pdf-lib`; no PDF receipts in v1; JPEG/PNG/WebP only; keep extensible | 2026-12-07 |
| F2 | Independent second-person approval required; production recovery disabled until a reviewer is formally designated | 2026-12-07 |
| F3 | Deletion-blocker checks implemented; exceptional deletion disabled until legal review | 2026-12-07 |
| F4 | Debt waivers approved for v1; creditor confirms explicitly; full action and confirmation in permanent history | 2026-12-07 |

## 11. External dependencies (the only open items)

| ID | Dependency | Owner | Effect until resolved |
|---|---|---|---|
| E1 | Formally designate an independent recovery reviewer (signed designation record, `RECOVERY_REVIEWERS` entry) and set up the private operations repository | Product owner | Production recovery disabled; a locked production group stays locked (reads continue) |
| E2 | Qualified legal review of any exceptional account-deletion process, and of retaining user-entered free text after anonymization | Product owner + qualified advisor | Exceptional deletion not implemented; standard blocker-based flow only |
