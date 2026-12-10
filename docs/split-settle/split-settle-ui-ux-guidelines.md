# Split & Settle — UI/UX Guidelines

**Status:** Revision 4 — final (D1–D10, C1–C14, F1–F4) · **Primary device:** phones 375–430 px wide
**Stack (existing):** React 19, Tailwind CSS 4, shadcn/Radix components in `client/src/components/ui`, lucide-react icons, framer-motion, react-hook-form + zod, React Query
**Related:** [Product requirements](split-settle-product-requirements.md) · [Financial rules](split-settle-financial-rules.md)

---

## 1. Design principles

1. **One question per screen on mobile.** "How much?" → "Who paid?" → "Split how?" — never a 12-field form.
2. **Answer "where do I stand?" in one glance.** The first thing on every screen that involves money is the user's own position in plain words.
3. **Never let the user save a wrong split.** Show the running remainder live; disable save until it is exactly ₹0.00, and say why.
4. **Words, signs and colour together.** "You owe ₹250" in an amber tone with an ↑ arrow icon; never colour alone.
5. **Thumb zone.** Primary actions sit in the bottom 40% of the screen; destructive actions are never in the thumb's resting spot.
6. **Consistent with the host app.** Uses the existing shadcn primitives, Geist font, radius and card styles; adds a finance-specific accent palette (§6) without restyling other modules.

---

## 2. Information architecture

```
/dashboard/split                      Home: summary cards, people you owe / owe you, recent activity, quick add
/dashboard/split/groups               Group list (cards)
/dashboard/split/groups/new           Create group (sheet on mobile)
/dashboard/split/groups/:id           Group: header balance + tabs [Expenses | Balances | Activity | Members]
/dashboard/split/groups/:id/expenses/:expenseId   Expense detail (shares, receipts, history)
/dashboard/split/groups/:id/settle    Settle up flow
/dashboard/split/people/:userId       Overall balance with one person (across groups)
/dashboard/split/personal             Personal expenses
/dashboard/split/insights             Analytics
/dashboard/split/activity             Cross-group activity + notifications
/split/invite/:token                  Invite acceptance (outside the dashboard layout, like /s/:token)
```

All routes are children of the existing `/dashboard` route (`ProtectedRoute` + `DashboardLayout`), so authentication, the navbar and the sidebar are reused. A single item **"Split & Settle"** (lucide `Wallet` or react-icons `FaWallet`, matching the existing icon set) is added to the shared `navigation` array in `components/layout/Sidebar.jsx`; that array already feeds both the desktop sidebar and `MobileSidebar`.

### 2.1 Mobile navigation inside the module

The host app has no bottom navigation (it uses a slide-in sheet). Inside Split & Settle only, a **module bottom bar** is shown below `md`:

```
┌───────────────────────────────────────────┐
│  Home    Groups    [ ＋ ]    Insights  Activity │   56 px + safe-area-inset-bottom
└───────────────────────────────────────────┘
```
- The centre ＋ opens "Add expense" (asks for group/person/personal first if not inside a group).
- Hidden on `md` and up; there, module tabs render as a horizontal segmented control under the page header.
- Page content gets `pb-[calc(56px+env(safe-area-inset-bottom))]` so nothing hides behind the bar.
- The bar is rendered by a `SplitLayout` wrapper component used by module pages only — `DashboardLayout` is not modified.
- *(Phase 4 decision P10)* The bottom bar is **deferred until its destinations (Home, Insights, Activity) exist**. Phase 4 adds tabs inside the group page only.

---

## 3. Key screens (mobile wireframes, 375 px)

### 3.1 Home
```
┌ Split & Settle ──────────────── 🔔 ┐
│ ┌────────────────────────────────┐ │
│ │ Overall you are owed            │ │  ← hero card, large tabular numerals
│ │ ₹1,250.00                       │ │
│ │ ↓ owed ₹1,700  ·  ↑ you owe ₹450│ │
│ └────────────────────────────────┘ │
│ [ Settle up ]  [ Add expense ]     │  ← 48 px buttons
│                                    │
│ This month  ₹23,450 your share  ›  │  ← links to Insights
│                                    │
│ People                             │
│ (P) Priya        you owe   ₹450 ›  │
│ (R) Ravi         owes you  ₹900 ›  │
│ (S) Sam          owes you  ₹800 ›  │
│                                    │
│ Recent activity                    │
│ Asha added "Groceries" ₹1,240 · Flat│
└────────────────────────────────────┘
│ Home  Groups  (＋)  Insights  Activity │
```

### 3.2 Group
```
┌ ← Goa trip                     ⋯ ┐
│ 🏖️ 6 members · ₹45,200 total       │
│ ┌──────────────────────────────┐ │
│ │ You are owed ₹1,250.00        │ │
│ │ [ Settle up ]                 │ │
│ └──────────────────────────────┘ │
│ [Expenses][Balances][Activity][Members] ← scrollable tabs, no overflow
│ ── Dec 5 ──                        │
│ 🍽 Dinner              you lent    │
│   Asha paid ₹1,412.50   ₹962.50    │
│ 🚕 Taxi                you borrowed│
│   Ravi paid ₹600        ₹100.00    │
└──────────────────────────────────┘
```
Expense rows are **cards/list rows**, not table rows. Right side always shows *my effect* ("you lent" / "you borrowed" / "not involved").

### 3.3 Add expense — stepper in a full-height sheet

| Step | Content | Notes |
|---|---|---|
| 1 Amount | Huge amount field (`inputmode="decimal"`, `enterkeyhint="next"`), description, category chips | Currency prefix fixed; invalid characters rejected as typed; max 2 decimals enforced while typing |
| 2 Paid by | Avatar grid; default "You"; "Multiple people" opens per-payer amounts with live remainder | |
| 3 Split | Segmented control: **Equally · Amounts · % · Shares · Items**; member rows with checkboxes / inputs | Sticky footer: `₹12.50 left to assign` (amber) → `All assigned ✓` (green) |
| 4 Details | Date (defaults today), notes, receipt | Optional; can save from step 3. Helper text under description and notes: "Visible to everyone in this group and kept in its history. Don't enter bank or card numbers, ID numbers, passwords or health details." (C5) |

- Sticky footer button "Save ₹1,412.50" — disabled with reason text when not balanced.
- Equal split: each row shows the exact computed share including the extra paisa ("₹33.34" for one person), so rounding is never hidden.
- Itemized: item cards with consumer avatar chips; tax/service/tip/discount section; per-person summary at the bottom (financial rules §3.5 IP-1–IP-6):
  - Under the tax/service/tip/discount inputs, always visible (not only in a tooltip): **"Tax, service charge and tip are shared in proportion to what each person ordered. Discounts are shared the same way."**
  - The per-person summary has three columns, **Items · Tax, tip & discount · Share**, e.g. `Asha  ₹400.00 · + ₹52.00 · ₹452.00`, and a total row whose figures equal the items total, the net adjustment and the expense amount. The adjustment is one signed figure per person (`+` for net charges, `−` for a net discount), never separate per-person tax/tip/discount amounts.
  - The values are taken from `details.members[]` of the preview/engine result, never recomputed by another formula.
  - Example in the help sheet: "Asha's items cost ₹400 and Ravi's ₹200, so Asha pays two thirds of the tax and tip, and Ravi one third."
- **Amount too small to split (`AMOUNT_TOO_SMALL_FOR_PARTICIPANTS`, financial rules §3.0):** save is disabled and the split step shows "₹0.02 can't be split between 3 people: everyone needs at least ₹0.01." For an equal split it adds "Use at least ₹0.03 or select fewer people." For other methods it names the people from `zeroShareMemberIds`: "Ravi's share would be ₹0.00. Increase the amount, change Ravi's share or items, or remove Ravi." Nobody is ever removed or set to ₹0.00 automatically.
- **Paid by → "Split equally between payers" (`AMOUNT_TOO_SMALL_FOR_PAYERS`, §4 PY-3):** "₹0.01 can't be split between 2 payers. Select fewer payers or enter each payer's amount." No payer is deselected automatically.
- Desktop/tablet: same steps rendered as a two-column dialog (inputs left, live summary right).
- Leaving with unsaved input asks for confirmation (existing `ConfirmDialog`).
- **Shares mode** accepts fractional shares with steppers (−/+ in steps of 0.5) and direct typing up to 2 decimals (`1.5`); each row shows the resulting amount live. Parsing is string-based, never `parseFloat`.
- Submit button shows a spinner (existing `LoadingButton`) and is disabled while pending. An `Idempotency-Key` is generated when the sheet opens (and a new one after a successful save), so a double-tap or retry can't create two expenses.
- *(Phase 3, ADR-011 revised)* Every amount, share, remainder and per-person figure in the sheet comes from `POST /preview` (server engine), requested about 300 ms after typing stops. While a preview is pending the summary shows "Calculating…"; if the server can't be reached, "Can't calculate the split right now" and Save is disabled. The client never computes shares itself.
- *(Phase 3)* `409 POSSIBLE_DUPLICATE` opens a dialog ("Looks like Dinner for ₹1,412.50 was just added by Asha") with **Save anyway** (resends the same request and key with `confirmDuplicate: true`) and **Don't save**.
- *(Phase 3)* `409 EXPENSE_CONFLICT` opens a dialog: "Someone changed this expense while you were editing." → **Review latest** (reloads the form with the current version) or **Discard my changes**.
- *(Phase 3)* The group header shows only the viewer's own balance ("You are owed ₹…" / "You owe ₹…" / "All settled up"); balances per person, pairwise and simplified views come in Phase 4 (§3.4); the module bottom bar is deferred (§2.1). The figure is shown only when the response says `balanceStatus: "verified"`. Otherwise the header reads "Balances are being verified", with no amount, and the locked banner appears.
- **Edit / Delete / Restore** actions are shown to **every active member** on every expense (ADR-024), subject to the archive and lock states. The detail sheet shows "Created by [member name]" ("Created by you" for the viewer). The member list uses neutral presentation: no "Owner" label (only "Admin", which marks the group-management role) and the owner is not pinned to the top.
- When editing, the sheet shows "Created by Asha. Your change will be recorded in the history under your name." ("Created by Asha (left the group)." when the creator has left, C12) and asks for an optional reason; the history shows "Edited by Ravi" — the actor's name, never a role.

### 3.4 Balances tab

*(Phase 4, approved — P17, phase-4 plan §9.)* Group page tabs: **Expenses · Balances · Members** (Activity in Phase 6).

1. **Your position** — "You are owed ₹1,250.00" / "You owe ₹450.00" / "All settled up", with a reconciliation chip "✓ Verified" / "Checking…" / "Under review".
2. **Where everyone stands** — "From recorded expenses". Each member's net as a horizontal **diverging bar** (left = owes, right = owed), name + amount in text. Former members in a collapsed group.
3. **Suggested payments** — dashed card; subtitle **"A plan to settle up with as few payments as possible. No money has moved and nothing is recorded."** No action buttons in Phase 4 (a **Record payment** action arrives with settlements in Phase 5).
4. **Pairwise balance breakdown** — behind a toggle, with: **"How the recorded expenses net out between each pair of people. These are not separate debts or payments; suggested payments combine them."** Rows involving former members carry "left the group". Never use the words "debts" or "original debts" for these rows.
5. **Recorded payments** — Phase 4 shows one muted line, "Payments you record will appear here." From Phase 5: pending settlements with a "Waiting for Priya to confirm" chip; the balance itself is **not** reduced until confirmation, and the copy says so ("Your balance updates when Priya confirms").

Tapping a member opens a **member balance sheet**: balance sentence, their pairwise rows, ledger history with running balance.

### 3.5 Settle up
Choose counterpart → amount prefilled with the full debt (editable; partial allowed) → method chips (Cash, UPI, Bank, Other) → optional reference → **Record payment**. Overpayment shows an inline warning that must be acknowledged. Result screen is honest about the pending state: "Payment recorded. Waiting for Priya to confirm — your balance will update then." When the receiver records it with the confirmation checkbox, the result shows the new position: "You and Ravi are settled up ✓".

### 3.5a Settlement states and actions

The UI always names the **confirmer** — the person who must confirm (receiver of a payment, creditor of a waiver, the other party of a reversal).

| State | Chip | Actions shown |
|---|---|---|
| Pending | ⏳ "Waiting for {confirmer} to confirm" (slate) + "pending since 3 Dec" | Confirmer: **Yes, confirm** / **Reject** · recorder/payer (payment), requester (reversal), recorder (waiver): **Cancel**, **Remind** |
| Confirmed | ✓ "Confirmed by {confirmer}" (emerald) | Either party of a payment or waiver: **Report a mistake** (starts a reversal request) |
| Rejected | ✕ "Rejected by {confirmer}" + reason (slate, struck-through amount) | None |
| Cancelled | "Cancelled by {name}" + reason (slate, struck-through amount) | None |

- **Confirmer banner** on Home and in the group: "Ravi says he paid you ₹400 — did you receive it?" with **Yes, received** / **No** (No asks for a reason).
- **Confirm in one step:** when the confirmer records it themselves, the form shows a checkbox "I confirm I received this money" (sends `confirmNow: true`).
- **Cancel** and **Reject** open a small sheet requiring a reason (3–300 chars) and showing "This will be recorded in the group history".
- **Remind** is disabled for 24 h after each reminder ("Reminder sent today") and after 10 reminders; automatic reminders are mentioned in the detail ("We'll also remind Priya after 3, 7 and 30 days").
- **Never** show countdowns or wording that implies automatic confirmation, cancellation or expiry (C8).
- **Placeholder confirmer (C2):** the pending item shows "Ravi isn't on Daily Routine yet — he needs to join to confirm" with **Share invite link** (native share sheet / copy) and, if an email was saved, **Email invite** (disabled for 24 h after sending; max 3). No Remind button.
- **Reversal request (C10)** — "Report a mistake" sheet: explains in one sentence what happens ("Priya must agree before this payment is undone. Until then nothing changes."), amount (defaults to the remaining reversible amount), reason. The resulting pending item reads "Request to undo ₹400 · waiting for Priya". Real refunds are recorded as a new payment instead, with a link "Money was actually paid back? Record a payment instead."
- **Waivers (F4):** on a person's balance row, the creditor sees **Forgive debt**; the debtor sees **Ask to forgive**.
  - Forgive (creditor): amount (max = what they owe you), optional note, and an explicit checkbox "I confirm I'm forgiving ₹250 that Sam owes me. No money changes hands." → confirmed in one step.
  - Ask to forgive (debtor): pending item "Asked Priya to forgive ₹250 · waiting for Priya"; Priya sees **Forgive** / **Decline**.
  - History shows "Priya forgave ₹250 owed by Sam" with the full timeline; waivers are labelled distinctly from payments everywhere and never appear in cash-flow figures.
- **Roles are always spelled out** in the confirmation sheet: who pays/forgives, who receives, who must confirm, and what changes ("Sam will owe ₹250 less").
- Settlement detail shows the full timeline: recorded → reminders → confirmed/rejected/cancelled, with who, in what capacity, when and the reason.

### 3.6 Insights
- Period selector (This month / Last month / 3 months / Custom) as chips.
- Donut: spending by category (my share) with a legend list of amount + percentage underneath — the list is the accessible version of the chart.
- Bar chart: monthly totals, last 6 months.
- Per-group breakdown list.
- Every chart has a "View as list" link; totals always match the list.

### 3.7 Main dashboard card (decision 9)

A compact card added to the existing main dashboard (`features/dashboard/pages/DashboardPage.jsx`), alongside the current cards; existing components (including `RecentNotes`) are not changed.

```
┌ Expenses ─────────────────── ⋯ ┐
│ Net  +₹800.00   (you are owed)  │
│ You owe ₹450 · Owed ₹1,250       │
│ This month ₹23,450 · 1 to confirm│
│                    Open ›        │
└──────────────────────────────────┘
```
- Data from `GET /split/dashboard/summary`; loads independently with its own skeleton; on error it shows a small retry state and never breaks the dashboard.
- **Visible by default for all users, including existing users (C4).** The `⋯` menu offers **Hide amounts** and **Hide this card**; the same options live in Settings under "Split & Settle" (`/split/preferences`), where a hidden card can be brought back.
- Masked: amounts render as "₹ • • • •", revealed with a tap (shoulder-surfing protection).
- Hidden entirely when the module flag is off or the user hid it.
- 375 px: full width; tablet/desktop: one grid cell like the other `StatCard`s.

### 3.7a Settings → Split & Settle
- Dashboard card: Show card (on by default) · Hide amounts (off by default).
- Email (C14, all **off** by default): "Email me when someone asks me to confirm a payment", "Email me reminders". Helper: "You'll always see these in the app."
- Account deletion readiness: link to the blocker screen (§3.7b).

### 3.7b Account deletion blocker screen (C3, F3)

Reached from Settings → Split & Settle → "Can I delete my account?" (and from the host app's deletion flow when one exists). Data: `GET /split/account/deletion-check`.

```
┌ ← Before you delete your account ──────────┐
│ You have 4 things to sort out first.       │
│                                            │
│ ① Outstanding balance · Flat               │
│   You owe Priya ₹450.00                    │
│   [ Record a payment ]  [ Ask to forgive ] │
│                                            │
│ ② Waiting for you · Goa trip               │
│   Ravi says he paid you ₹400               │
│   [ Yes, received ]  [ Reject ]            │
│                                            │
│ ③ You own "Goa trip"                       │
│   Groups need an owner.                    │
│   [ Transfer ownership ]                   │
│                                            │
│ ④ "Office lunch" is being verified         │
│   Changes are paused while support checks  │
│   the balances. Nothing for you to do.     │
│                                            │
│ [ Delete account ]  (disabled)             │
└────────────────────────────────────────────┘
```

| Blocker | Explanation shown | Actions |
|---|---|---|
| Outstanding balance — you owe | "You owe {name} ₹X in {group}." | Record a payment · Ask to forgive |
| Outstanding balance — you're owed | "{name} owes you ₹X in {group}." | Remind · Forgive debt |
| Pending — you must confirm | "{name} says … — please confirm or reject." | Confirm · Reject |
| Pending — you recorded/requested | "Waiting for {name} to confirm ₹X." | Remind · Cancel (with reason) |
| Pending — confirmer has no account | "{name} needs to join Daily Routine to confirm." | Share invite · Email invite · Cancel |
| Group ownership | "Groups need an owner. Choose someone to take over {group}." | Transfer ownership; if only people without accounts remain: Archive group |
| Locked group | "{group} is being verified by support. You can't change anything until that's finished." | None |

- Each action opens the normal workflow; nothing on this screen confirms, cancels or forgives on someone else's behalf.
- The list refreshes after each action; when empty: "You're all settled. Your financial history will be kept with your name removed."
- There is no "delete anyway" option (F3).
- 375 px: one card per blocker, full-width buttons stacked; no tables.

### 3.8 Read-only and locked states
- **Former member** (left or removed, C1): group page shows a banner "You left this group on 3 Dec" or "You were removed from this group on 3 Dec", followed by "You can view records that involve you." All add/edit/settle controls are absent (not just disabled); lists contain only records involving them.
- **Group locked:** banner "Balances are being verified. Adding and changing expenses is paused." Read actions continue; write buttons are disabled with that explanation.
  - *(Phase 4, approved — P5, R6, R7, S5, S6.)* Banner text: **"Balances are being checked. Adding, editing or deleting expenses, leaving and removing members are paused. You can still view everything, rename the group, manage invites and transfer ownership."** followed by "Under review since 8 Dec · Reference R-7KQ2-M9XD" (the public reference only; never internal ids or details).
  - **No amounts anywhere while locked or unverified**: header, balances, suggested payments, pairwise rows, member history and group cards show "Balances are being verified" instead of figures. Expense rows and details keep description, category, date, payer and participant names but show "Amount hidden while balances are checked" for every figure (totals, payer amounts, shares, items, tax, tip, discounts); receipts are not loaded ("Receipts are hidden while balances are checked").
  - **Previously loaded data is discarded**: any response with `balanceStatus ≠ "verified"` or a locked group, and any `423 GROUP_LOCKED`, removes the group's cached balance, member-detail and group-list data before re-rendering. A figure is shown only when its own response says `"verified"`.
- **Anonymized members** display as "Former member · K7Q2" with a neutral avatar.

---

## 4. Responsive rules

| Breakpoint | Layout |
|---|---|
| < 640 px (375/390/430 phones) | Single column; bottom bar; sheets open full height from the bottom; tabs scroll horizontally *inside their own container* only |
| 640–1023 px (tablet) | Two-column cards on Home and Groups; sheets become centered dialogs (max-w-lg); bottom bar until `md` (768) |
| ≥ 1024 px (desktop) | Existing sidebar; content `max-w-6xl`; group page shows list + balances side by side; Add expense as a dialog with live summary panel |

Hard rules:
- **No horizontal overflow at any width ≥ 320 px.** Long names truncate with `truncate`/`min-w-0`; amounts never truncate (they shrink one font step, then wrap the label instead).
- **No tables on mobile.** Any tabular data (reports, export preview) renders as stacked cards below `md`.
- Touch targets ≥ 44 × 44 px; at least 8 px between adjacent targets.
- Inputs use ≥ 16 px font to prevent iOS zoom on focus.
- Respect `env(safe-area-inset-*)` for the bottom bar and sheets.
- `prefers-reduced-motion`: disable framer-motion transitions except opacity.

---

## 5. Money presentation

| Situation | Text | Tone |
|---|---|---|
| Positive balance | "You are owed ₹1,250.00" / "Ravi owes you ₹900.00" | green-700 on green-50 |
| Negative balance | "You owe ₹450.00" / "You owe Priya ₹450.00" | amber-700 on amber-50 (not red: owing is normal, not an error) |
| Zero | "All settled up" | slate |
| Errors (mismatch) | "₹0.01 left to assign" | red-600 only for validation |

- All amounts use `font-variant-numeric: tabular-nums` (`tabular-nums` class) and the shared `formatMoney()` (financial rules §1.4).
- Never show raw minor units or negative signs for balances in user-facing text; the sentence carries the direction.
- Screen readers: `aria-label="You owe Priya 450 rupees"`; charts have `role="img"` + `aria-label` summary, plus the list alternative.
- Amount input: shows `₹` prefix, accepts `1,234.5`, normalizes on blur to `1,234.50`, rejects a third decimal as typed.

---

## 6. Visual language

- Reuse existing tokens from `client/src/index.css` (`--card`, `--border`, `--radius`, Geist). The rest of the app uses indigo-600 as the active colour; Split & Settle keeps indigo for navigation/primary buttons and adds:
  - Positive: `emerald` scale · Negative: `amber` scale · Neutral: `slate`
  - Chart palette: 6 categorical colours validated for contrast in light and dark (to be finalized with the `dataviz` method in Phase 7).
- Hero/summary cards: subtle gradient (indigo-600 → violet-600) with white text, as the only "fintech" flourish; everything else stays calm white cards on the existing `bg-slate-100` page.
- Category icons from lucide (Utensils, ShoppingCart, Car, Fuel, Home, Zap, …).
- Avatars: existing `ui/avatar`; placeholders show initials with a dashed ring and a "not on Daily Routine" label in member lists.
- Dark mode: a `themeSlice` exists but the app's layout is light-only today; components will use tokens so dark mode works when the host app enables it (not a v1 requirement).

---

## 7. Charts

No chart library is installed. Planned: three small SVG components in `features/split-settle/components/charts/` (Donut, BarChart, DivergingBar), ~100–150 lines each, no dependency (ADR-009). Requirements:
- Render from integer minor units; label with `formatMoney`.
- Responsive via `viewBox` and container width; no fixed pixel widths.
- Tap a segment/bar to show its value (no hover-only information).
- "View as list" alternative for every chart.

---

## 8. Receipts on mobile

- Upload button offers camera and gallery (`<input type="file" accept="image/jpeg,image/png,image/webp">`; `capture` not forced so users can choose).
- Images are downscaled and re-encoded client-side (canvas, longest side 1600 px, JPEG quality ~0.8, orientation applied) before upload; this already removes EXIF, and the server strips metadata again regardless.
- **Supported formats are shown before picking (C7, F1):** under the upload button, "JPEG, PNG or WebP photos, up to 5 MB. PDFs aren't supported yet." The file input's `accept` lists exactly these types.
- **HEIC is rejected in v1.** If a HEIC file reaches the app and the browser can decode it, the client converts it to JPEG during re-encoding; otherwise it is not uploaded and the user sees: "HEIC photos aren't supported yet. Please choose a JPEG, PNG or WebP photo, or upload a screenshot. On iPhone: Settings → Camera → Formats → Most Compatible."
- A PDF selected anyway (some pickers ignore `accept`): "PDF receipts aren't supported yet. Upload a photo or screenshot (JPEG, PNG or WebP)." 
- A short note under the upload button: "Location and camera details are removed from photos."
- Progress bar, cancel, retry. Thumbnails in expense detail; full-screen viewer with pinch-zoom (native image zoom in a dialog).

---

## 9. Empty, loading and error states

Reuse `EmptyState`, `ErrorState`, `LoadingState`, `ui/skeleton`:
- New user: illustration-free empty state with two clear actions — "Create a group" and "Add a personal expense" — plus a 3-line explainer of how splitting works.
- Skeletons mimic the final cards (no layout shift).
- Network failure on save: keep the form open with the user's input; "Couldn't save. Try again" retries with the **same** `Idempotency-Key`.
- 409 conflict: dialog showing "Ravi changed this expense" with their version vs yours; choose "Use theirs" or "Edit again".

---

## 10. Viewport test checklist (every phase with UI)

Test in Chrome DevTools device mode **and** at least one real phone:

| Width | Device class |
|---|---|
| 375 px | iPhone SE / mini |
| 390 px | iPhone 12–15 |
| 430 px | iPhone Pro Max |
| 768 px and 820 px | Tablet portrait |
| 1024 px | Tablet landscape / small laptop |
| 1440 px | Desktop |

For each screen check: no horizontal scroll (`document.documentElement.scrollWidth === clientWidth`), long names (40 chars) and large amounts (₹1,00,00,000.00) fit, keyboard doesn't cover the active input or the save button, bottom bar respects safe area, focus order is logical, and 200% text zoom remains usable.
