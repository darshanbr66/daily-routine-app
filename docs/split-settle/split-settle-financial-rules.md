# Split & Settle — Financial Rules

**Status:** Revision 6 — Revision 5 plus the approved Phase 4 plan decisions (P1–P17, R1–R8, safeguards S1–S7; [phase-4 plan](split-settle-phase-4-plan.md)): simplification §6, reconciliation §11.2, locks FL-7–FL-9, recovery roles and signatures §11.8. Phase 4 items are approved but **not yet implemented**. Revision 5 = Revision 4 (decisions D1–D10, C1–C14, F1–F4) plus the Phase 1 review of financial edge cases: minimum-share rule MS-1–MS-4 (§3.0), payer rules PY-1–PY-4 (§4), itemized presentation IP-1–IP-6 (§3.5) · **Normative.** Code and tests must follow this document; where they disagree, this document wins until it is changed by review.
**Related:** [Database design](split-settle-database-design.md) · [Backend architecture](split-settle-backend-architecture.md) · [Testing strategy](split-settle-testing-strategy.md) · [ADRs](split-settle-architecture-decisions.md)

> **Source of truth.** The append-only ledger (§10) is the financial source of truth. Cached balances are a read optimisation only and must never override, correct or substitute for the ledger (§11).

---

## 1. Representation of money

### 1.1 Integer minor units

| Rule | Detail |
|---|---|
| R-1 | Every amount is an **integer number of minor units** (paise for INR). ₹12.50 is stored as `1250`. |
| R-2 | Stored as a MongoDB/JS `Number` that must satisfy `Number.isSafeInteger(x)`. No `Decimal128`, no floats, no strings in the database (ADR-002). |
| R-3 | Field names carry the unit: `amountMinor`, `paidMinor`, `shareMinor`, `deltaMinor`. |
| R-4 | Each group has a `currency` (ISO 4217), immutable once it has financial activity. **v1 enables only `INR`.** The currency registry (§1.5) is the only place that knows exponents and limits, so adding currencies needs configuration, not engine changes. |
| R-5 | Single expense amount: `1 ≤ amountMinor ≤ maxMinor(currency)`; for INR `1_000_000_000` (₹1 crore). |
| R-6 | Intermediate products that can exceed 2^53 (`amount × weight`) are computed with **BigInt** and converted back only after division, with a safe-integer assertion. |
| R-7 | Amounts in different currencies are never added, compared or netted. Every aggregation groups by currency first. |

Headroom: 10^5 expenses × 10^9 = 10^14 paise per group, far below 2^53 ≈ 9.007 × 10^15.

### 1.2 Forbidden operations

Forbidden anywhere in financial code paths (enforced by review and the static check in the testing strategy §5):

- `parseFloat`, `Number("12.5")` on user money input, `* 100`, `/ 100`, `Math.round` on money, `toFixed` on money.
- Summing amounts that are not integers, or summing across currencies.
- Formatting by dividing by 100 (use the string formatter in §1.4).

### 1.3 Parsing user input (client and server use the same algorithm)

```
parseMoney(input: string, currency) -> integer | error
  e = exponent(currency)                              // INR: 2

1. s = input.trim(); remove the currency symbol, spaces and "," (Indian or Western grouping)
2. must match  ^(0|[1-9]\d{0,11})(\.\d{1,e})?$   (e = 0 → no decimal part allowed)
   else INVALID_AMOUNT — no sign, no exponent notation, no leading zeros, ≤ e decimals
3. [whole, frac=""] = s.split(".")
4. minor = BigInt(whole) * 10n**BigInt(e) + BigInt(frac.padEnd(e, "0") || "0")
5. assert 1 ≤ minor ≤ maxMinor(currency)          else AMOUNT_OUT_OF_RANGE
6. return Number(minor)
```

| Input (INR) | Result |
|---|---|
| `"12.5"` | 1250 |
| `"₹1,23,456.78"` | 12345678 |
| `"0.01"` | 1 |
| `"12.345"` | **error** (too many decimals — never rounded) |
| `"-5"`, `"1e3"`, `"0.00"`, `""` | **error** |

The API accepts only JSON integers in `*Minor` fields; string parsing happens in the client. The server validates every integer (§8).

### 1.4 Formatting

```
formatMoney(minor, currency) ->
  e     = exponent(currency)
  sign  = minor < 0 ? "−" : ""
  abs   = |minor|                      (BigInt)
  whole = abs / 10^e ; frac = abs % 10^e zero-padded to e digits
  return sign + symbol(currency) + groupDigits(whole, locale(currency)) + (e > 0 ? "." + frac : "")
```
`groupDigits` uses `Intl.NumberFormat(locale).format()` on the **integer** part only (`en-IN` for INR → ₹1,23,456.78).

### 1.5 Currency registry

```js
CURRENCIES = {
  INR: { exponent: 2, symbol: "₹", locale: "en-IN", maxMinor: 1_000_000_000, enabled: true },
  // future examples (disabled): USD {2}, EUR {2}, JPY {0}, KWD {3}
}
```
Enabling a currency = adding an entry with `enabled: true`, plus tests for its exponent. A group's currency never changes; there is no FX conversion inside a group (ADR-012).

---

## 2. Core allocation function

Every split method reduces to one deterministic function.

### 2.1 Definition — largest remainder (Hamilton) method

```
allocate(total, weights[], keys[]) -> shares[]

Inputs
  total   : integer ≥ 0
  weights : integers ≥ 0, W = Σ weights > 0
  keys    : unique strings (member ids), used only to break ties

Steps
  for each i:
    num_i = BigInt(total) * BigInt(w_i)
    q_i   = num_i / W          (BigInt floor division)
    r_i   = num_i % W          (0 ≤ r_i < W)
  R = total − Σ q_i            (0 ≤ R < count of i with w_i > 0)
  order = indices sorted by (r_i DESC, keys[i] ASC)          ← deterministic
  for the first R indices in `order` with w_i > 0:  q_i += 1
  return q
```

### 2.2 Guarantees (each is a property test)

| ID | Property |
|---|---|
| P-1 | Σ shares = total, exactly. |
| P-2 | Each share is `floor(exact)` or `floor(exact) + 1`, `exact = total·w_i/W`. |
| P-3 | `w_i = 0 ⇒ share_i = 0`. |
| P-4 | Input order never changes the per-key result. |
| P-5 | Equal weights ⇒ shares differ by at most 1 minor unit. |
| P-6 | Monotonic: `w_i > w_j ⇒ share_i ≥ share_j` (strict: equal weights may differ by the 1-unit tie-break, P-5). |

### 2.3 Tie-break rule
Ties in remainder go to **member id ascending** (ObjectId hex compare). Maximum unfairness: 1 paisa per expense per person (ADR-003).

---

## 3. Split methods

All methods produce `shares: [{ memberId, shareMinor }]` with Σ = `amountMinor`, **one entry per included participant, each ≥ 1 minor unit** (§3.0).

### 3.0 Minimum-share rule

Three requirements apply to every split, and they can't all be met for every input (₹0.01 between two people can't give both ≥ 1 paisa and still add up to ₹0.01). The engine therefore **rejects** such a split instead of weakening one of them.

| Rule | Detail |
|---|---|
| MS-1 | **Every included participant gets ≥ 1 minor unit.** If the computed share of any included participant is 0, the whole split is rejected with `422 AMOUNT_TOO_SMALL_FOR_PARTICIPANTS`. The engine never stores or returns a 0 share, never removes an included participant, and never changes the amount, the weights or the rounding to make the split fit. Nothing is stored. |
| MS-2 | **Included participant** = equal: every listed participant · exact: every entry (0 is already rejected, §9 #4) · percentage: `bps > 0` · shares: `shareUnits > 0` · itemized: every member with `shareUnits > 0` on at least one item. A member entered with 0% or 0 shares is **not** included: that is the user's explicit choice (§9 #5), not a removal by the engine, and such members are not listed in the result. |
| MS-3 | The check is on the **computed** share after the single rounding (§2), not just on the count of people. Equal split: rejected exactly when `amountMinor < participants` (minimum `amountMinor = participants`). Percentage, shares and itemized can be rejected even when there are more paise than people, e.g. 0.01% of ₹1, a 0.01-share member at ₹1, a 1-paisa item shared by two, or a discount that absorbs someone's whole subtotal. |
| MS-4 | Error details (no personal data): `{ amountMinor, participantCount, zeroShareMemberIds, minimumAmountMinor? }`. `zeroShareMemberIds` lists the included participants whose share would be 0, in input order. `minimumAmountMinor` is present for the equal method only, where it is exact. The UI names those people and offers: increase the amount, change their percentage/shares/items, or deselect them (§UI 3.3). |

The previous behaviour (drop zero shares with a `ZERO_SHARE_DROPPED` warning) is withdrawn; the engine emits no such warning.

### 3.1 Equal
`weights = 1` per selected participant.

**E-1 — ₹100 among A, B, C:** `10000 / 3` → 3333 each, remainders equal, R = 1 → A.
Result **A 3334, B 3333, C 3333**.
**E-2 — ₹0.02 among 3:** A 1, B 1, C would be 0 → **rejected** `AMOUNT_TOO_SMALL_FOR_PARTICIPANTS` `{ amountMinor: 2, participantCount: 3, zeroShareMemberIds: ["C"], minimumAmountMinor: 3 }`.
**E-3 — ₹0.01 between A and B:** **rejected** `{ amountMinor: 1, participantCount: 2, zeroShareMemberIds: ["B"], minimumAmountMinor: 2 }`. Neither a 0 share for B nor dropping B is allowed.
**E-4 — ₹0.03 among 3:** A 1, B 1, C 1 (smallest accepted amount).

### 3.2 Exact amounts
Σ entered shares must equal the total exactly, else `422 SPLIT_TOTAL_MISMATCH { expectedMinor, actualMinor, differenceMinor }`. The server never adjusts a share.
**X-1:** ₹1,000 as 400.00 + 350.00 + 249.99 → difference 1 paisa → rejected.

### 3.3 Percentage
Entered with ≤ 2 decimals, stored as **basis points** (100% = 10 000). Σ must be 10 000 exactly, else `422 PERCENT_TOTAL_MISMATCH`.
**P-1 — ₹99.99 at 50/50:** 4999.5 each → **A 5000, B 4999**.
**P-2 — ₹1,000 at 33.33/33.33/33.34:** 33330, 33330, 33340 (exact).
**P-3 — 0.01% / 99.99%:** at ₹1 A's exact share is 0.01 paisa → **rejected** (MS-1, `zeroShareMemberIds: ["A"]`). The smallest accepted amount is ₹50: A's exact share is 0.5 paisa, the remainders tie and A's id sorts first (§2.3) → A 1, B 4999.

### 3.4 Shares (fractional shares supported)

**Decision (approved):** shares may be fractional, e.g. 1.5 shares.

| Rule | Detail |
|---|---|
| SH-1 | Shares are entered with **at most 2 decimal places** (0.01 granularity). |
| SH-2 | Stored as integer **share units**: `shareUnits = shares × 100` (1.5 shares → `150`). Parsed with the same string algorithm as money (§1.3, exponent 2) — never `parseFloat`. |
| SH-3 | Range per participant: `1 ≤ shareUnits ≤ 100_000` (0.01–1000 shares). 0 / omitted = not participating. A participant with ≥ 1 unit whose computed share is 0 paisa makes the split fail (MS-1), e.g. ₹10 at 0.01 : 1000 shares. |
| SH-4 | Weights for `allocate` are the `shareUnits` integers. Because allocation uses ratios, scaling all shares by 100 changes nothing for whole-number inputs. |

**S-1 — ₹1,000 rent, shares 2 : 1 : 1** → units 200/100/100 → A 50000, B 25000, C 25000.
**S-2 — ₹500, shares 1 : 1 : 1 : 4** → W = 700 → q = 7142, 7142, 7142, 28571, R = 3 → **A 7143, B 7143, C 7143, D 28571**.
**S-3 — ₹1,000, shares A 1.5, B 1, C 0.5** → units 150/100/50, W = 300.
`100000×150/300 = 50000 r0`; `100000×100/300 = 33333 r100`; `100000×50/300 = 16666 r200`; R = 1 → largest remainder C.
Result **A 50000, B 33333, C 16667** (Σ 100000 ✓).
**S-4 — ₹1,200, shares 1.5 : 1 : 1 : 0.5** → A 45000, B 30000, C 30000, D 15000.

### 3.5 Itemized
```
items:       [{ label, amountMinor > 0, consumers: [{ memberId, shareUnits? }] (≥1) }]
adjustments: { taxMinor ≥ 0, serviceMinor ≥ 0, tipMinor ≥ 0, discountMinor ≥ 0 }

1. itemShares = allocate(item.amountMinor, consumers' shareUnits (default 100 each), consumers)
2. subtotal_u = Σ itemShares_u ;  S = Σ items
3. E = tax + service + tip − discount
4. Require amountMinor = S + E                      else 422 ITEMIZED_TOTAL_MISMATCH
5. Require E ≥ −S                                    else 422 DISCOUNT_TOO_LARGE
6. E ≥ 0: share_u = subtotal_u + allocate(E, subtotal)_u
   E < 0: share_u = subtotal_u − allocate(−E, subtotal)_u
```
Because `allocate(−E)_u ≤ ceil(−E·s_u/S) ≤ s_u` when `−E ≤ S`, no share can be negative (property P-7).

**I-1 — dinner ₹1,412.50:** Pizza 600 (A,B), Pasta 350 (C), Drinks 300 (A,B,C); tax 62.50, tip 100.
Subtotals A 40000, B 40000, C 45000; E = 16250 → extras 5200, 5200, 5850.
Final **A 45200, B 45200, C 50850** (Σ 141250 ✓).

**I-2 — 1-paisa item shared by two:** Pizza ₹500 (A), Chutney ₹0.01 (A, B). Chutney → A 1, B 0 (tie-break); B's subtotal is 0, so B's share of any tax or tip is 0 too (proportional) → **rejected** (MS-1, `zeroShareMemberIds: ["B"]`). With Chutney ₹0.02 → A 50001, B 1.
**I-3 — discount absorbing a subtotal:** item ₹1.00 shared by A and B (50 / 50), tax ₹0.10, discount ₹1.09 → E = −99, deductions A 50, B 49 → A would be 0 → **rejected**. With discount ₹0.98 → A 1, B 1.

#### How itemized adjustments are presented (IP-1 – IP-6)

Tax, service charge, tip and discount are **not** split equally per person and **not** per item. Users must be able to see this before saving.

| Rule | Detail |
|---|---|
| IP-1 | Tax, service charge and tip are added together, the discount is subtracted, and the result (the **adjustment**, `E`) is shared **in proportion to each person's item subtotal**: someone whose items cost twice as much pays twice as much tax, service and tip, and receives twice as much discount. |
| IP-2 | Charges and discount are combined first and distributed **once** (one rounding, §2). The UI shows one adjustment line per person, not separate tax, tip and discount amounts per person, because those separate amounts are never computed and wouldn't add up exactly. |
| IP-3 | A person's subtotal comes from their items only: an item is split between the people who had it (by their share units, default equal) before any adjustment is applied. A person with a 0 subtotal gets no adjustment (and the split is rejected, I-2). |
| IP-4 | The per-person summary shows, for every person: items subtotal, adjustment (signed: `+ ₹52.00` / `− ₹1.13`) and final share, plus a total row (Σ subtotals = items total, Σ adjustments = `E`, Σ shares = expense amount). The API returns these as `details.members[] = { memberId, subtotalMinor, adjustmentMinor, shareMinor }`; the UI must not recompute them differently. |
| IP-5 | Fixed explanatory text near the tax/tip/discount inputs: **"Tax, service charge and tip are shared in proportion to what each person ordered. Discounts are shared the same way."** When an adjustment is rounded, the extra paisa follows §2 (largest remainder, then member id), at most 1 paisa per person. |
| IP-6 | The discount can't exceed items + charges (`DISCOUNT_TOO_LARGE`); no share is ever negative (P-7); every person keeps ≥ 1 paisa or the split is rejected (MS-1). |

---

## 4. Payers

```
payers: [{ memberId, paidMinor > 0 }]   1 ≤ count ≤ 10, unique
Σ paidMinor = amountMinor               else 422 PAYER_TOTAL_MISMATCH
```

| Rule | Detail |
|---|---|
| PY-1 | Every stored payer paid ≥ 1 minor unit (`paidMinor = 0` → `INVALID_AMOUNT`). A payer need not be a participant. |
| PY-2 | Σ `paidMinor` = `amountMinor` exactly; never adjusted (`PAYER_TOTAL_MISMATCH` with `expectedMinor`, `actualMinor`, `differenceMinor`). |
| PY-3 | **"Split payment equally between payers"** uses `allocate(amount, 1 per payer)`. If the amount can't give every selected payer ≥ 1 paisa (`amountMinor < number of payers`), it is **rejected** with `422 AMOUNT_TOO_SMALL_FOR_PAYERS` `{ amountMinor, payerCount, minimumAmountMinor }`. A selected payer is never dropped. The previous `ZERO_PAYMENT_DROPPED` warning is withdrawn. |
| PY-4 | **Explicit unequal contributions** (the user enters each payer's amount) are accepted only when every amount passes PY-1 and the amounts satisfy PY-2. Nothing is redistributed. |

**PY-3 example:** ₹0.01 split equally between payers A and B → rejected `{ amountMinor: 1, payerCount: 2, minimumAmountMinor: 2 }`; ₹0.02 → A 1, B 1. ₹10.00 entered as A ₹0.01 + B ₹9.99 → accepted (PY-4).

---

## 5. From events to balances

### 5.1 Net effect of one expense
```
net_m = paid_m − share_m            Invariant N-1: Σ net_m = 0
```
Sign convention everywhere: **positive = the group owes this member; negative = this member owes the group.**

### 5.2 Pairwise decomposition ("who owes whom")
```
creditors = net > 0 sorted (net DESC, id ASC); debtors = net < 0 sorted (|net| DESC, id ASC)
two-pointer match: x = min(remaining debt, remaining credit) → edge { from: debtor, to: creditor, amountMinor: x }
```
Invariant N-2: for every member, `Σ incoming − Σ outgoing edges = net_m`.
**M-1:** ₹3,000 hotel; A paid 2,000, B paid 1,000; equal A/B/C → nets A +100000, B 0, C −100000 → **C → A ₹1,000**.

### 5.3 Settlement effect (applies only when the settlement is **confirmed**)
For every settlement kind (payment, waiver, reversal — role table §7.1), with ledger payer P, ledger receiver R and amount `x`:
```
delta_P = +x    delta_R = −x    edge { from: R, to: P, amountMinor: x }
```
**ST-1:** C owes A ₹1,000; C's ₹400 settlement is confirmed by A → C still owes **₹600**.
While the same settlement is `pending`, C still owes ₹1,000 (shown with "₹400 awaiting A's confirmation").

### 5.4 Balances
```
Balance(m)    = Σ deltaMinor for m over all ledger entries of the group
Pairwise(a→b) = Σ edges a→b − Σ edges b→a
B-1: Σ_m Balance(m) = 0        B-2: Balance(m) = Σ_x Pairwise(x→m) − Σ_x Pairwise(m→x)
```
Only ledger entries count. Pending, rejected and cancelled settlements have **no** ledger entries, so by construction they cannot change any balance.

---

*(Phase 4)* §5.4 values are always read at one ledger sequence `S` (the group's `ledgerSeq`) and verified against the cache before they are shown (§11.2, phase-4 plan §6). In the UI, `Pairwise` rows are called the **pairwise balance breakdown**; they are never presented as separate debts or payments. With several payers they come from the deterministic per-entry decomposition (§5.2), not from proportional attribution.

---

## 6. Debt simplification

*(Phase 4, decision P16 — revised.)*

```
simplify(confirmedBalances) -> transfers[]      // safe integers, Σ = 0, else ENGINE_INVARIANT_VIOLATION
  B = non-zero balances sorted by member id
  A = exactFirst(B):  repeat: for creditors (balance DESC, id ASC), the lowest-id debtor with exactly the
                      opposite balance → one transfer, both removed; then loopOnly(remaining)
  G = loopOnly(B):    repeat: c = largest creditor (balance DESC, id ASC); d = largest debtor (|balance| DESC, id ASC)
                      x = min(balance_c, |balance_d|); emit { from: d, to: c, x }; update; drop zeros
  return |A| ≤ |G| ? A : G
```

| Property | Status |
|---|---|
| Preserves every member's net balance | Guaranteed |
| ≤ n − 1 transfers (n = members with non-zero balance) | Guaranteed |
| Every transfer > 0, integers only | Guaranteed |
| Deterministic | Guaranteed |
| Never more transfers than the loop alone | Guaranteed (final comparison) |
| Exact-match pass keeps the global minimum reachable | Proven (phase-4 plan §2.3) |
| Globally minimal transfers | **Not guaranteed** (NP-hard); accepted |

Members with a zero balance — including former members — never appear in suggested payments. The UI calls the result **suggested payments**: no money has moved and nothing is recorded.

**SIM-1:** A owes B ₹100, B owes C ₹100 → **A pays C ₹100**.
**SIM-2:** A +₹200, B +₹200, E +₹300, C −₹300, D −₹400 → loop alone gives 4 transfers; exact-first gives **C→E ₹300, D→A ₹200, D→B ₹200** (3), which is returned.

Simplification is a **view**: it never writes ledger entries. Suggestions are computed from confirmed balances; pending settlements are displayed alongside ("₹400 pending") and subtracted only for the *suggested amount* shown to the payer, never from the balance itself.

---

## 7. Settlement lifecycle

**Decisions (approved):** settlements always require explicit confirmation by the designated **confirmer**. Nothing is ever confirmed, cancelled or expired automatically — not after a timeout, not for admins, not for placeholders, not by operators, not by any background job (decision 8, C2, C8). Debt waivers are part of v1 (F4).

### 7.1 Settlement kinds and roles

Every settlement has a **ledger payer** and a **ledger receiver**. On confirmation the ledger payer's balance increases by the amount (they owe less / are owed more) and the ledger receiver's balance decreases (they are owed less / owe more) — §5.3. All roles are stored on the settlement document when it is created and never change.

#### Role table

| Kind | Real money moves? | Ledger payer | Ledger receiver | Debtor / creditor before | Who can create | **Confirmer** (stored `confirmerMember`) | Who can cancel while pending | Ledger entry kind |
|---|---|---|---|---|---|---|---|---|
| `payment` | Yes (outside the app) | the member who paid | the member who received | payer is usually the debtor; receiver the creditor (overpayment allowed with confirmation) | any active member (`recordedBy`) | the **receiver** | recorder or ledger payer | `settlement` |
| `waiver` | **No** | the **debtor** | the **creditor** | debtor owes creditor ≥ amount | the debtor (a *request*) or the creditor (`recordedBy`) | the **creditor** — always, even when the debtor created it | recorder | `waiver` |
| `reversal` of a confirmed payment or waiver S (S: ledger payer P, ledger receiver R) | No (corrects a record) | **R** | **P** | — | P or R (`requestedBy`), both active | the **other one** of P and R (the counterparty of the requester) | requester | `settlement_reversal` |

Rules that follow from the table:
- The confirmer is always the member whose position becomes **less favourable**, or — for reversals — the party who did not ask. Nobody else (owner, admin, recorder, app admin, operator, background job) can confirm.
- A creditor who records a waiver or a receiver who records a payment may confirm in the same request (`confirmNow: true`): two transitions are written, created → pending → confirmed, both by the confirmer. This is explicit confirmation, not auto-confirmation.
- Reversals apply to confirmed `payment` and `waiver` settlements only — never to a reversal (record a new payment or waiver instead). Money actually paid back is a new `payment`, not a reversal.

#### Worked role examples

| Situation | Kind | Ledger payer → receiver | Confirmer | Effect when confirmed |
|---|---|---|---|---|
| Ravi pays Priya ₹400; Ravi records it | payment | Ravi → Priya | Priya | Ravi owes ₹400 less |
| Priya records Ravi's ₹400 with "I received it" | payment, `confirmNow` | Ravi → Priya | Priya (in the same request) | as above |
| Priya forgives Sam's ₹250 | waiver | Sam → Priya | Priya | Sam owes ₹250 less; no money moved |
| Sam asks Priya to forgive ₹250 | waiver (request) | Sam → Priya | Priya | only if Priya confirms |
| Priya confirmed Ravi's ₹400 by mistake; Priya asks to undo | reversal of the payment | Priya → Ravi | Ravi | Ravi owes ₹400 again |
| Ravi says his own recorded ₹400 was wrong; asks to undo | reversal of the payment | Priya → Ravi | Priya | Ravi owes ₹400 again |
| Priya's ₹250 waiver for Sam was a mistake; Priya asks to undo | reversal of the waiver | Priya → Sam | Sam | Sam owes ₹250 again |

#### Amount limits (checked at creation **and** again at confirmation)
| Kind | Limit | Failure |
|---|---|---|
| payment | ≤ outstanding debt from payer to receiver, unless `allowOverpayment: true` | `409 OVERPAYMENT_CONFIRMATION_REQUIRED` |
| waiver | ≤ outstanding debt from debtor to creditor (no overpayment ever) | `409 WAIVER_EXCEEDS_DEBT` |
| reversal | ≤ S amount − Σ confirmed reversals of S; at most one pending reversal of S | `409 REVERSAL_EXCEEDS_SETTLEMENT` / `REVERSAL_ALREADY_PENDING` |

### 7.2 States

| State | Meaning | Ledger effect | Terminal |
|---|---|---|---|
| `pending` | Recorded/requested, awaiting the confirmer's explicit confirmation | **None** | No |
| `confirmed` | Confirmer explicitly confirmed | One ledger entry posted in the same transaction | Yes |
| `rejected` | Confirmer declined (reason required) | None | Yes |
| `cancelled` | Withdrawn by an authorized canceller before confirmation (reason required) | None | Yes |

```mermaid
stateDiagram-v2
  [*] --> pending: recorded / requested
  pending --> confirmed: confirmer confirms explicitly → ledger entry posted
  pending --> rejected: confirmer rejects (reason)
  pending --> cancelled: authorized canceller cancels (reason)
  confirmed --> [*]
  rejected --> [*]
  cancelled --> [*]
```

### 7.3 Authorization rules

| Action | Allowed | Never allowed |
|---|---|---|
| Record `payment` | Any active member | Former members |
| Request `reversal` | P or R of the original (ledger payer/receiver), both active, original a confirmed payment or waiver | Third parties, owners/admins acting for others |
| Record `waiver` | The debtor or the creditor of the pair, both active | Third parties |
| Confirm / reject | `confirmerMember` only | Owner, admin, recorder (unless they are the confirmer), app admins, operators |
| Confirm in the same request (`confirmNow: true`) | Only when the caller **is** the confirmer (e.g. a receiver recording money they received) — two audited transitions | Anyone else (`403 NOT_CONFIRMER`) |
| Cancel | `payment`: recorder or ledger payer · `waiver`: recorder · `reversal`: requester | Confirmer (rejects instead), owner/admin, app admins, operators, any automatic process |
| Remind | Recorder, payer or requester (§7.5) | — |

### 7.4 Rules

| ID | Rule |
|---|---|
| SL-1 | Every settlement is created `pending` (with `confirmNow`, the confirm transition follows in the same transaction). |
| SL-2 | Only `confirmerMember` may confirm or reject (§7.3). |
| SL-3 | Placeholders cannot confirm. A settlement whose confirmer is a placeholder stays `pending` **indefinitely** until the placeholder links an account via invite and confirms. No proxy confirmation (C2). |
| SL-4 | Transitions are conditional updates `{ _id, status: "pending" }`; a concurrent second transition fails with `409 SETTLEMENT_STATE`. |
| SL-5 | Confirmed, rejected and cancelled settlements are never edited or deleted. |
| SL-6 | On confirmation, amount limits are re-checked against current confirmed balances (overpayment for payments; outstanding debt for waivers; remaining reversible amount for reversals). If exceeded, payments need `allowOverpayment: true` again; waivers and reversals are refused (`409`) and must be re-requested. |
| SL-7 | **Never auto-confirm, never auto-cancel, never expire** (C8). Time only triggers reminders. |
| SL-8 | Cancellation and rejection require a reason (3–300 chars). |
| SL-9 | A member who is payer, receiver, recorder, requester or confirmer of a pending settlement cannot leave or be removed until it is resolved. |
| SL-10 | Every transition writes an immutable `SplitSettlementTransition` record (actor, capacity, reason) and an activity record in the same transaction; confirmed settlements also write their ledger entry in that transaction. For waivers this means the full history — request or record, confirmation, ledger `waiver` entry — is permanent (F4). The confirmer and other party are notified (§7.5). |
| SL-11 | At most one pending reversal per original settlement; reversals of reversals are not allowed (record a new payment instead). |
| SL-12 | Reversals and waivers require both parties to be active members (`MEMBER_INACTIVE` otherwise) — a former member can't be given a new balance. |

### 7.5 Reminders and invitations (C2)

| Mechanism | Rule |
|---|---|
| Manual reminder | "Remind" by recorder, ledger payer or requester → in-app notification to the confirmer (+ email only if the confirmer's `email.reminders` preference is on, C14). Max 1 per settlement per 24 h, 10 in total. Never changes status. |
| Automatic reminders | Scheduled outbox jobs at 3, 7 and 30 days pending; then none (manual only). Each job re-reads the settlement and does nothing unless it is still `pending`. It creates an in-app notification and sends an email **only if the confirmer's `email.reminders` preference is on at send time**. Reminders never change settlement status or any financial data. |
| Confirmer is a placeholder | No notification is possible. The UI offers **Invite {name}** (share the invite link) and, if a contact email was entered for the placeholder, **Email invite** — sent only on an explicit member action, max 1 per 24 h and 3 per invite. The settlement shows "{name} needs to join to confirm". |
| Audit | Every reminder and invite send is recorded in activity (who, when, channel); content never includes other members' balances. |


---

## 8. Validation rules (server, always)

| Code | Rule |
|---|---|
| `INVALID_AMOUNT` | Not a safe integer, ≤ 0, or > currency max; money text in the wrong format (§1.3) |
| `AMOUNT_OUT_OF_RANGE` | Money text that parses to 0 or above the currency max (§1.3) |
| `INVALID_PERCENT` | Basis points not an integer in 0–10 000; percentage text with more than 2 decimals or above 100 |
| `SPLIT_TOTAL_MISMATCH` · `PAYER_TOTAL_MISMATCH` · `PERCENT_TOTAL_MISMATCH` · `ITEMIZED_TOTAL_MISMATCH` | Totals don't match exactly |
| `INVALID_SHARE_UNITS` | Not an integer, < 1 or > 100 000, or all zero |
| `AMOUNT_TOO_SMALL_FOR_PARTICIPANTS` | An included participant's computed share would be 0 (§3.0 MS-1) |
| `AMOUNT_TOO_SMALL_FOR_PAYERS` | "Split payment equally" with fewer paise than selected payers (§4 PY-3) |
| `DISCOUNT_TOO_LARGE` | Itemized discount exceeds items + charges |
| `DUPLICATE_MEMBER` | Same member twice in a list |
| `MEMBER_NOT_IN_GROUP` · `MEMBER_INACTIVE` | Unknown member / new or changed amounts for a former member / reversal or waiver involving a former member |
| `ITEM_WITHOUT_CONSUMER` | Item has no consumer |
| `CURRENCY_MISMATCH` · `CURRENCY_NOT_ENABLED` | Currency differs from group / not enabled in registry |
| `INVALID_DATE` | Not a valid `YYYY-MM-DD`, > today + 1 day, or before 2000-01-01 |
| `SPLIT_RECALCULATION_MISMATCH` | Client-sent shares differ from the server's computation by any amount |

The server recomputes every share; client shares are only compared, never trusted.

Malformed input (wrong types, unknown fields, list limits, invalid member ids, unknown split method) is `400 VALIDATION_ERROR`. A broken internal guarantee (e.g. shares not adding up) is `500 ENGINE_INVARIANT_VIOLATION` and nothing is stored. Engine warnings (not errors): `ONLY_PAYER_PARTICIPATES` (§9 #1). The former `ZERO_SHARE_DROPPED` and `ZERO_PAYMENT_DROPPED` warnings no longer exist; those cases are rejected (§3.0, §4 PY-3). Engine implementation notes: `server/src/services/split/engine/README.md`.

---

## 9. Edge cases and decided behaviour

| # | Case | Behaviour |
|---|---|---|
| 1 | Payer is the only participant | Allowed; net 0; UI suggests a personal expense instead |
| 2 | Payer not a participant | Allowed |
| 3 | Amount too small for every included participant to get ≥ 1 paisa (any method) | Rejected `AMOUNT_TOO_SMALL_FOR_PARTICIPANTS`; no zero shares, nobody removed (§3.0) |
| 4 | Exact split with a 0 share | Rejected — deselect the member |
| 5 | 0% / 0 shares for someone | Not participating |
| 6 | Item with no consumer | Rejected |
| 7 | Editing after settlements | Allowed (any active member, ADR-024); warning that balances will change |
| 8 | Deleting an expense | Soft delete + reversal entry; restorable |
| 9 | Former member's amounts unchanged in an edit | Allowed |
| 10 | Former member's amounts changed | Rejected `MEMBER_INACTIVE` |
| 11 | Leave/remove with non-zero ledger balance or a pending settlement | Rejected `MEMBER_HAS_BALANCE` / `MEMBER_HAS_PENDING_SETTLEMENTS` |
| 12 | Settlement > outstanding debt | Requires `allowOverpayment: true` at recording and again at confirmation if still over |
| 13 | Payer = receiver | Rejected |
| 14 | Concurrent edits | Stale `version` → `409 EXPENSE_CONFLICT` |
| 15 | Retried / double-tapped request | Same `Idempotency-Key` → original result replayed (§12) |
| 16 | Same expense entered by two members | Probable-duplicate warning; user decides |
| 17 | Changing group currency | Forbidden once any expense or settlement exists |
| 18 | Group deletion | Only with all ledger balances 0 and no pending settlements; otherwise archive |
| 19 | Pending settlement while expenses change | Unaffected until confirmation; SL-6 re-check on confirm |
| 20 | Settlement whose confirmer is a placeholder | Stays pending indefinitely; invite and reminders only (SL-3, §7.5) |
| 21 | Placeholder linked to an account | Same member id; no ledger rewrite |
| 22 | Personal expense | No ledger entries ever |
| 23 | Future date | Rejected in v1 |
| 24 | Account deletion requested | Blocked while any blocker B1–B4 remains (§11.9); resolved only through the workflows in §11.10; no exception path in v1 (F3) |
| 25 | Group financially locked | All financial writes `423 GROUP_LOCKED`; reads continue |
| 26 | Expense creator has left; another member edits it | Allowed for every active member (ADR-024); audited with the actual actor; the former creator's own amounts still protected by #10 (C12) |
| 27 | Pending settlement for a very long time | Stays pending; reminders at 3/7/30 days; never auto-cancelled (C8) |
| 28 | Reversal requested of a partially reversed settlement | Only the remaining amount; one pending reversal at a time (SL-11) |
| 29 | Retry of an operation months or years later with the same key | Replayed from the permanent idempotency record; never applied twice (CC-9) |
| 30 | Waiver requested by the debtor, creditor never answers | Stays pending forever; reminders only; the debtor may cancel (SL-7) |
| 31 | Group locked while a production reviewer is not yet designated | Stays locked (reads continue); recovery is not enabled in production until a reviewer is designated (F2, §11.8) |
| 32 | Reversal of a reversal | Refused; record a new payment or waiver |
| 33 | "Split payment equally" with fewer paise than selected payers | Rejected `AMOUNT_TOO_SMALL_FOR_PAYERS`; no payer dropped (§4 PY-3) |
| 34 | Explicit payer amounts where one is 0 | Rejected `INVALID_AMOUNT` (§4 PY-1) |

---

## 10. Ledger model

```mermaid
flowchart LR
  A[Expense create / edit / delete / restore] -->|same transaction| L[(SplitLedgerEntry<br/>append-only)]
  S[Settlement confirm / reversal confirm] -->|same transaction| L
  C[Controlled recovery correction] -->|same transaction + recovery record| L
  L --> B[Balance = Σ deltaMinor]
  L --> P[Pairwise = Σ edges]
  L -. rebuilds .-> K[Cached balances on group]
```

- Each financial event appends one **SplitLedgerEntry** with `postings[]` and `edges[]`, kinds: `expense`, `expense_reversal`, `settlement` (payments), `waiver`, `settlement_reversal` (reversals of payments or waivers), `correction`.
- **Edit** = reversal of the previous version's entry + a new entry, in one transaction. **Delete** = reversal. **Restore** = new entry.
- Each entry carries a per-group **sequence** (`group.ledgerSeq` incremented in the same transaction): a total, gap-free order per group, and a database-level serialisation point for concurrent writers on any number of server instances (§12).
- On insert the ledger service asserts N-1 and N-2; failure aborts the transaction and locks the group (§11.7).
- `edges` are computed by the engine's `computeEdges(nets)` (§5.2, `engine/netting.js`); a reversal's postings and edges are the exact negation of its target (`negateEntry`).
- *(Phase 3)* Every edit — also a purely descriptive one (description, category, date, notes) — appends a reversal and a new entry, so "each active expense has exactly one un-reversed entry at its current version" always holds.
- The cached `balanceMinor` on each member is updated with `$inc` in the same transaction. It is **derived** data: on any disagreement the cache is rebuilt from the ledger, never the other way round.

---

## 11. Financial integrity and recovery

### 11.1 Principles
1. **The ledger is the source of truth.** Balances are defined as Σ ledger postings. Caches, reports and UI figures are derived and disposable.
2. **Append-only.** No ledger entry, settlement transition, expense revision, activity record or recovery record is ever updated or deleted through the application. Mistakes are corrected by *new* compensating records.
3. **Fail closed.** If an invariant can't be verified, the group is locked for financial writes rather than allowed to drift.
4. **Every correction is attributable.** Who, when, why, and the before/after state are recorded permanently.

### 11.2 Ledger reconciliation
`reconcileGroup(groupId)` produces a report comparing four views:

| View | Computed from | Role |
|---|---|---|
| **L** Ledger balances | Σ postings per member | Truth |
| **K** Cached balances | `members[].balanceMinor` | Must equal L |
| **D** Document recomputation | Engine run over the current version of each active expense + each confirmed settlement (and reversals) | Must equal L; detects posting bugs or out-of-band document edits |
| **E** Edge consistency | Σ edges per member | Must equal L (N-2) |

Checks (all must pass): `ΣL = 0`, `K = L`, `D = L`, `E = L`, sequence integrity (§11.3), one-to-one mapping between source documents and un-reversed ledger entries (§11.3).

Outcomes:
- **Clean** → record `lastReconciledSeq` and timestamp on the group.
- **Only K differs** → cache drift: the group is locked automatically; the operator runs the reviewed `rebuild-cache` recovery action (§11.8), re-runs reconciliation and unlocks with approval. Nothing is rebuilt or unlocked automatically. The ledger is never adjusted to match the cache.
- **D or E differs, or structural check fails** → lock the group (`reason: "reconciliation_failed"`), raise a critical log with all vectors; resolution only through controlled recovery.

When it runs: after every integration-test scenario; after every recovery action; on demand via `scripts/split-reconcile.js`; on a schedule; and inline on every financial write.

*(Phase 4 — normative details in the phase-4 plan §4–§5.)*
- **Snapshot.** All views are read in one MongoDB snapshot session (one cluster time, no write gate). A run that can't finish within the snapshot window fails closed: nothing is recorded. If snapshot reads are unavailable in an environment, the scheduled worker stays disabled (R2).
- **Checks** R01–R16, including **R16**: every checkpoint equals the prefix of the complete ledger. `cache_drift` only when the per-member cache check is the *only* failure; every structural failure is `reconciliation_failed`. An `expenseCount` mismatch is a warning and never locks by itself (R5).
- **Reports** are canonical JSON with a `reportHash`; failed reports, checkpoint reports and pre-unlock clean reports are stored append-only, each tied to its exact `sequence` and `reportHash` (R4, S7).
- **Checkpoints** (R1, S1) are created only from a clean full reconciliation, in one transaction conditional on the group's exact `ledgerSeq` and the report hash. Full reconciliation always recomputes L from sequence 1 and verifies every checkpoint.
- **Schedule** (P2, P14): a lease-based worker on every instance (not the outbox) reconciles every group whose `ledgerSeq` advanced **and** every group at least once per 24 h. Leases carry an owner, an expiry (database clock) and a fencing token; every write of a run is fenced, so a worker that lost its lease can't record anything (S2).
- **Inline** (P13): before appending, `ledger.append` checks that sequences `1..first−1` are all present and nothing exists at or beyond `first`, and that each touched member's cache equals the latest checkpoint balance plus the postings after it; after appending, `Σ K = 0`.

*(Step 4.4 as implemented.)*
- **Checkpoint-relative balance.** For a member `m` touched by the write, with `C` the group's latest checkpoint by sequence: `cache(m) = C.balance(m) + Σ postings(m) with sequence in (C.sequence, first)`, in exact integer paise (BigInt), every posting of `m` in that range a safe integer. A member absent from `C.balances` has checkpoint balance 0 (only non-zero balances are stored). Former members are handled by the same rule, with no special case: their ledger balance is 0 (R14), and an edit that keeps them with exactly the same amounts (§ member rules) posts a reversal and a new entry for them whose net change is 0, so they are checked like any touched member. Without a checkpoint the sum runs from sequence 1.
- **The checkpoint must be trustworthy before it is used:** its group, `sequence ≥ 1`, `entryCount = sequence`, canonical rows, `balancesHash`, and the clean `checkpoint` report it names (same group and sequence, matching hash, clean body, L vector = balances). It must lie below `first`; a checkpoint at or beyond `first` is impossible and fails the check. An invalid checkpoint is **never skipped and never replaced by an older one**: the write fails closed.
- **Failure.** Any failure aborts the whole transaction — no entry, no cache change, no expense, no revision, no activity, no idempotency result — and the group is locked: `cache_drift` when only the member check failed for a plain cache mismatch, otherwise `reconciliation_failed` (P6; an invalid checkpoint or a non-safe-integer posting counts as ledger corruption). The Σ K = 0 check keeps its existing `ledger_invariant` lock. The response is `423 GROUP_LOCKED` with the public reference only. On an already-locked group the incident is attached and the original lock details are kept (P7).
- **Checkpoints are created** only by a clean full reconciliation of at least 500 new entries since the previous checkpoint, inside the fenced recording transaction; until the Step 4.5 lease worker supplies the fence, no checkpoint is written (phase-4 plan §0.5).

### 11.3 Duplicate and missing transaction detection

**Prevented at the database level (unique indexes):**
| Guard | Prevents |
|---|---|
| `split_idempotency_keys` `_id` = hash(user, key), unique, written in the same transaction, never deleted | Same request applied twice — at any time |
| `split_ledger_entries {group, sequence}` unique | Two entries claiming the same position |
| `split_ledger_entries {source.type, source.id, source.version, kind}` unique | Posting/reversing the same version twice |
| `split_expenses {createdBy, idempotencyKey}` and `split_settlements {recordedBy, idempotencyKey}` unique (permanent) | Duplicate creates, as a second layer behind the durable idempotency records |
| Status-conditional settlement transitions | Confirming twice |

**Detected by reconciliation (should be impossible; detection proves it):**
| Check | Indicates |
|---|---|
| Sequences are exactly `1..group.ledgerSeq` | Gap = missing entry (aborted transactions roll back the `$inc`, so a gap is never legitimate); excess = phantom entry |
| Each active expense has exactly one un-reversed `expense` entry whose `source.version` = current version | Missing or duplicated posting |
| Each deleted expense has none un-reversed | Missing reversal |
| Each `confirmed` settlement has exactly one entry of the matching kind (`settlement` / `waiver` / `settlement_reversal`); `pending`/`rejected`/`cancelled` have none | Settlement posted in a wrong state / missing |
| Σ confirmed reversals of a settlement ≤ its amount; every waiver entry ≤ the debtor→creditor debt at its sequence | Over-reversal / over-waiver |
| Each reversal points to an entry of the same group whose negation it exactly is | Corrupted reversal |

**Business-level duplicates (not errors):** a probable-duplicate check returns `409 POSSIBLE_DUPLICATE`, and the user decides. *(Phase 3, final)* A new expense is a probable duplicate of an **active** expense of the same group created **within the last 10 minutes** with the same `amountMinor`, the same `expenseDate`, the same **set** of payer member ids and an **exactly equal normalized description** (Unicode NFC, trimmed, internal whitespace collapsed to one space, lower-cased). No substring or similarity matching. Resending with `confirmDuplicate: true` saves it. Only creates are checked. Members can later flag a suspected duplicate expense (§11.6.3).

### 11.4 Interrupted operation recovery

| Interruption | Why it's safe | Recovery |
|---|---|---|
| Server crash / instance restart mid-transaction | The transaction is never committed; MongoDB discards it | Client retries with the same `Idempotency-Key` |
| Network loss after commit, before response | Committed once | Retry hits the idempotency record → replay of the original result |
| "Unknown commit result" from the driver | Driver retries commit; idempotency record makes the operation safe to retry | Automatic |
| Transient write conflicts (two instances writing one group) | One transaction aborts | Driver retries the callback (callback is idempotent: no side effects inside) |
| Retries exhausted | Nothing committed | `503 TRY_AGAIN`; client retries with the same key |
| Side effects (notifications, emails, scheduled reconciliation) | Not executed inside the transaction | Written as **outbox** records in the same transaction; a worker on any instance claims them with a lease (`findOneAndUpdate` on `status`/`lockedUntil`) and processes them at least once; handlers are idempotent |
| Receipt upload interrupted | Files are stored as `pending` first, attached to an expense in a transaction later | A cleanup job deletes `pending` files older than 24 h |
| Recovery script interrupted | Each recovery action is one transaction with its recovery record | Re-run is safe: actions are keyed by incident id + step |

No in-memory or process-local queue or lock is relied upon anywhere for correctness.

### 11.5 Expense reversal and correction
- **Edit:** permitted for **every active member** of the group, whoever created the expense and whatever their role — including when the creator has left the group (C12; equal member rights, ADR-024, 2026-12-10). The creator, the owner and admins have no extra expense rights. Authorization is evaluated at the time of the edit; the revision and the activity record store the actual actor (`actorMember`, `actorUser`; the revision also keeps `actorRole` internally), and the creator (if still active) and all involved members are notified. Requires the current `version`. Ledger: reversal of the old entry + new entry. A new immutable revision stores the full financial snapshot, actor and change reason (optional text).
- **Delete:** soft delete, reversal entry, revision. **Restore:** new entry, revision. Same permissions.
- **History is permanent:** revisions, reversals and activity are never removed while the group exists, and no application API can edit or delete them. Every active member can read the full history of every expense (former members: expenses that involve them).
- **Edits involving former members** may not change their amounts (`MEMBER_INACTIVE`); correcting those requires the member to be re-added or a controlled recovery correction.

### 11.6 Settlement disputes

#### 11.6.1 Before confirmation
The confirmer rejects with a reason (`rejected`) or an authorized canceller cancels with a reason (`cancelled`, §7.3). No ledger effect ever existed, so nothing has to be undone. Both are terminal; a corrected payment is recorded as a new settlement.

#### 11.6.2 After confirmation — reversal settlement (C10)
Original settlement S — a confirmed **payment** or **waiver** with ledger payer P and ledger receiver R, amount x. A reversal S′ is a new settlement with `kind: "reversal"`, `reverses: S` (role table §7.1):

| Field | Value |
|---|---|
| Ledger payer / receiver | **R → P** (the opposite direction of S, so it offsets S) |
| `requestedBy` | P or R |
| `confirmerMember` | the other one of P and R (the **counterparty**) |
| Amount | 1 … (x − Σ confirmed reversals of S); one pending reversal at a time |

Worked cases:
- **R requests** ("I confirmed by mistake; P never paid") → P confirms. On confirmation P owes R again.
- **P requests** ("I recorded the wrong amount; R confirmed it anyway") → R confirms. Both parties have then explicitly agreed.
- If the counterparty rejects, S stands; the dispute continues outside the app or via a new reversal request (with reminders, never automatic).
- If the counterparty is a placeholder (only possible when the placeholder was P) → pending until they join (SL-3).
- If either party has left the group → refused (SL-12); the group admin can re-add them, or the operator handles it as a reviewed recovery incident.

On confirmation a `settlement_reversal` ledger entry (postings: R +a, P −a; edge P → R) is posted, linked to S's entry. S itself never changes; all records and transitions remain visible.

#### 11.6.3 Disputing an expense
Any member involved in an expense can **flag** it (`disputed: true`, reason), which notifies the creator and admins. A flag has no financial effect; it is resolved by an edit/delete (by any active member, ADR-024) or by clearing the flag with a note (any active member). Flags and resolutions are in the activity history.

### 11.7 Group-level financial locks

```js
group.financialLock = { state: "unlocked" | "locked", reason, incidentId, lockedAt, lockedBy: "system" | userId }
```
| Rule | Detail |
|---|---|
| FL-1 | Every financial transaction updates the group with the filter `{ _id, status: "active", "financialLock.state": "unlocked" }`. The lock is therefore enforced **inside the database transaction**, on every instance, with no race. |
| FL-2 | Locked → all financial writes return `423 GROUP_LOCKED` with a user-safe reason; reads, activity and non-financial changes (name, icon) continue. UI shows a banner "Balances are being verified; changes are paused." |
| FL-3 | Automatic lock triggers: ledger invariant failure on write, reconciliation failure, cache drift. |
| FL-4 | Manual lock: only via the controlled recovery script (not via any API endpoint). |
| FL-5 | Unlock: only via the recovery script, only after a clean reconciliation is recorded for the current `ledgerSeq`, and — in production — only with designated-reviewer approval (§11.8). While no reviewer is designated, production groups cannot be unlocked (F2). |
| FL-6 | Archived groups are read-only by status, independent of the lock. |
| FL-7 | *(Phase 4, R7, S6)* While locked, **no financial amount** (balances, pairwise rows, suggested payments, running balances, ledger deltas, group totals, the `balances` block of expense responses) appears in any response — group lists, group views, balances endpoints, member details, expense responses, idempotent replays, error bodies — or in any UI state, including previously loaded data. **Recorded expense amounts are hidden too** (Q1, strict): totals, payer amounts, shares, split inputs (amounts, percentages, share units), itemized amounts and adjustments, itemized breakdowns, in lists, details, revisions, write responses and replays; receipt previews and downloads are refused (`423`). Non-financial fields (description, category, date, notes, who paid and who took part) stay visible read-only. Stored documents are never changed by redaction. |
| FL-8 | *(Phase 4, P7, P9, R6, S5)* Each lock has an internal `incidentId` and a separate short public reference `publicRef` (`R-XXXX-XXXX`). Members see only the message, `publicRef` and the lock date — never the internal id, reason, database names, reviewer details or recovery information. `attachIncident` adds an incident to an existing lock without changing its reason, time or origin (further incidents go to `relatedIncidents`). Operator locks record `lockedBy: "operator"` and the operator's registry id; an operator never acts as an application user. |
| FL-9 | *(Phase 4)* Ownership transfer, renaming and invites remain available while locked (non-financial, FL-2); leaving and removing members are financial and paused. |

### 11.8 Controlled recovery and audit requirements

Recovery happens only through version-controlled scripts in `server/scripts/split-recovery/`, run by the system operator (the developer) against the database — never through user-facing endpoints, and never by application admins (decision 3).

**Allowed recovery actions**
| Action | Effect |
|---|---|
| `lock` / `unlock` | FL-4/FL-5 |
| `rebuild-cache` | Set `members[].balanceMinor` from L |
| `post-correction` | Append a `correction` ledger entry (Σ postings = 0, edges consistent) linked to an incident, e.g. to compensate an entry created by a bug |
| `repost-missing` | Append the entry for a source document whose posting is proven missing |
| `reverse-duplicate` | Append a reversal for a proven duplicate entry |

Never allowed: updating or deleting ledger entries, revisions, transitions, activity or recovery records; editing amounts on expense/settlement documents outside the normal service methods.

**Independent second-person review (C11)**

Production recovery requires approval by an independent reviewer before execution.

| Role | Who | Requirements |
|---|---|---|
| Operator | The developer (executes scripts) | Database access; cannot approve their own action |
| Reviewer | A named, trusted second person — e.g. a peer developer, technical mentor or accountant — listed in `RECOVERY_REVIEWERS` in the private operations repository | Not the operator; not a member of the affected group; no database access needed; bound to confidentiality |

*(Phase 4 — R3, S3, S4; the complete design is in the phase-4 plan §8, and it supersedes the approval-file and `RECOVERY_REVIEWERS` details below where they differ.)*
- **Three separate roles:** operator (database access, operator key), reviewer (reviewer key, no database access, not a member of the group in any status), and **key custodian** (holds the product-owner registry key; neither operator nor reviewer). Production recovery stays disabled until three independent people hold these roles; until then the pinned custodian key in `scripts/split-recovery/trust.js` is empty.
- **Identity:** a custodian-signed registry lists operators and reviewers with Ed25519 public keys, validity dates and each reviewer's disclosed application accounts; rollback to an older registry version is refused.
- **Binding:** the reviewer signs an approval bound to the incident, group, database, environment, operator, registry version, packet hash, steps, expected post-reconciliation report hash and a random `approvalId`; valid for at most **72 hours** (R8). Signatures use Ed25519 over domain-separated, versioned canonical JSON (RFC 8785 subset).
- **Execution:** at most two steps per packet — `apply` (all corrections and/or the cache rebuild in one transaction) and `unlock` — each keyed by the unique `{ incidentId, step }`; `unlock` requires a stored clean `pre_unlock` report at the current `ledgerSeq` whose hash equals the approved expectation.

**Production recovery is disabled until a reviewer is formally designated (F2).** Designation = a signed designation record in the private operations repository (`reviewers/<name>.md`: name, contact, scope, independence statement, start date, acceptance signature/approval by the reviewer and the product owner) plus the reviewer's entry in `RECOVERY_REVIEWERS`. The scripts ship with an empty `RECOVERY_REVIEWERS` list; while it is empty, every production action except read-only reconciliation and `lock` exits with "Production recovery is not enabled: no designated reviewer". Without a designated, available reviewer the affected group stays locked (reads continue). There is no emergency bypass for corrections or unlocking.

What needs review:
| Action | Review |
|---|---|
| Reconciliation (read-only), `lock` | None needed (protective). `lock` is reported to the reviewer within 24 h. |
| `unlock`, `rebuild-cache`, `post-correction`, `repost-missing`, `reverse-duplicate` | **Prior approval required** (and production recovery enabled, F2) |
| Any action in non-production (local DB, `SPLIT_ENV` ≠ `production`) | Not required |

**Procedure**
1. Lock the group (`incidentId` required).
2. Run reconciliation; save the report.
3. Run the action in **dry-run** mode. It writes a **review packet** (JSON): incident id, group id, `writeSeq`/`ledgerSeq` at packet time, reconciliation report, the exact entries to append, before/after L/K/D vectors, reason, operator, script git commit — member ids only, no names or emails — and prints its SHA-256 **packet hash**.
4. **Review.** The operator shares the packet with the reviewer through the private operations repository (a pull request adding `incidents/<incidentId>/packet.json`). The reviewer checks it and records an approval: the pull-request approval from the reviewer's own account plus `approval.json` `{ incidentId, packetHash, reviewer, decision: "approved" | "rejected", comments, approvedAt }`. If no repository is available, a signed email containing the same fields is the fallback evidence.
5. Execute with `--execute --approval approval.json --confirm-db=<name>`. The script refuses unless: the approval decision is `approved`; the reviewer is listed and differs from the operator; a freshly computed packet hash matches `packetHash` (so the database state is unchanged — the group is locked, so `writeSeq` must be identical); the target database matches. One transaction then writes the ledger entries **and** an immutable `SplitRecoveryAction` record `{ incidentId, action, operator, reason, packetHash, review: { reviewer, approvedAt, evidenceRef }, beforeVectors, afterVectors, ledgerEntryIds, scriptVersion, createdAt }`.
6. Re-run reconciliation; must be clean.
7. Unlock (itself a reviewed action, normally approved together with the fix in the same packet). A group activity record "Balances were verified and corrected by support" with a plain-language summary is written, and affected members are notified.

### 11.9 Account deletion blockers and anonymization (decision 4, C3, C5, F3)
The app has no account-deletion flow today. Split & Settle provides (a) the **blocker check** and the blocker screen, and (b) the **anonymization service** that a future deletion flow must call. Both are implemented in v1.

**Blockers** — `getAccountDeletionBlockers(userId)`; deletion is refused while any exists:
| Blocker | Meaning | Resolution workflow (§11.10) |
|---|---|---|
| B1 Outstanding balance | Non-zero ledger balance in any group, active or archived | Settle (payments) or confirmed waivers |
| B2 Pending settlement | Any pending payment, waiver or reversal where the user is ledger payer, ledger receiver, recorder, requester or confirmer | Confirm / reject (as confirmer) or cancel (as authorized canceller) |
| B3 Group ownership | Owner of a group that has other active members | Transfer ownership to an active registered member; if the only other members are placeholders, archive the group |
| B4 Locked group | Member of a group whose financial lock is active | Wait for reviewed recovery (only possible once a reviewer is designated, F2) |

**Anonymization** — `anonymizeSplitIdentity(userId)` (one transaction) re-checks the blockers **inside the transaction** and refuses if any exist. **There is no exception or override in v1** (F3).

What it changes (mutable data only):
- each membership: `user: null`, `anonymized: true`, `displayName: "Former member · K7Q2"` (stable per-group suffix), `email: null`, `status: "left"` with `leftAt`/`leftAtSeq` if still active (balance is 0 by B1);
- denormalized `user` fields on expenses and settlements → null; `uploadedBy` on receipts → null;
- invites for the user's memberships revoked; notifications and preferences deleted.

**Auditability guarantees (cannot be destroyed):**
- Immutable collections — ledger entries, expense revisions, settlement transitions, activity, recovery actions — are **never read for update** by the anonymization service; it has no code path to them, and the model guards reject changes anyway. Tests compare collection checksums before and after.
- Member ids never change, so every ledger entry, transition and revision still resolves to a member record (now "Former member · K7Q2"); reconciliation results are identical before and after.
- Durable idempotency records contain no user id (only a hash, CC-9), so they are kept and keep protecting against duplicates.
- An immutable activity record `member_anonymized` is written in every affected group (member id, no personal data).

**No accidental access (cannot be granted):**
- `loadGroupAccess` matches members by `user`; anonymized members have `user: null`, and members with `anonymized: true` are excluded explicitly as well (defence in depth).
- Invite acceptance refuses anonymized members, and their invites are revoked in the same transaction.
- No linking by email exists anywhere, so re-registering with the same address links to nothing.
- Placeholder logic distinguishes `anonymized: true` from ordinary placeholders: anonymized members can't be renamed, re-invited or re-linked.

**Retained user-entered text (C5):** descriptions, notes and settlement references/notes are not changed; the UI warns users not to enter sensitive personal information.

### 11.10 Resolving deletion blockers (C3, F3)

Every blocker has a documented, user-driven workflow; none of them confirms, cancels or waives anything on another person's behalf.

| Blocker | Workflow | Who acts | Audit |
|---|---|---|---|
| B1 — user owes money | Record a **payment**; the receiver confirms | user + receiver | transitions, ledger `settlement`, activity |
| B1 — user is owed money | Ask the debtor to pay (reminders), or **forgive**: record a **waiver** as creditor and confirm it (`confirmNow`) | user (as creditor) | transitions, ledger `waiver`, activity |
| B1 — user owes money and can't pay | **Ask to forgive**: request a waiver; the creditor decides | creditor confirms or rejects | as above |
| B2 — user is the confirmer | Confirm or reject | user | transition |
| B2 — user recorded/requested it | Cancel with a reason, or remind | user | transition / activity |
| B3 | **Transfer ownership** (`POST /groups/:id/transfer-ownership`) to an active registered member; or archive the group if no other registered member exists | user (owner) | activity |
| B4 | None for the user; the screen explains the group is under review | operator + designated reviewer | recovery records |
| Counterparty is a placeholder | Invite them (link or member-triggered email); they must join to confirm | user + placeholder | activity |

**Exceptional deletion (e.g. a legal erasure request that can't wait for blockers) is not implemented in v1 (F3).** It stays disabled until a qualified legal review approves a specific process, which would then require a new ADR and a documentation update. Until then, such requests are handled outside the product by the product owner, and the ledger is never altered to make a deletion possible.

---

## 12. Concurrency and idempotency rules

| ID | Rule |
|---|---|
| CC-1 | Correctness must hold with **any number of backend instances**. No in-memory queue, mutex or cache is relied on for correctness. |
| CC-2 | Every financial write is one MongoDB transaction (majority write concern, snapshot read concern); no non-transactional fallback (ADR-004). |
| CC-3 | Every financial transaction begins with a conditional `findOneAndUpdate` on the group (`$inc writeSeq` and, when entries are appended, `ledgerSeq`; filter on status and lock). Concurrent transactions on the same group therefore conflict in the database and are serialized by abort-and-retry. |
| CC-4 | Expenses use optimistic concurrency (`version`); settlements use status-conditional transitions. |
| CC-5 | Every financial mutation (group expenses, personal expenses, settlements and their transitions, reminders, member leave/remove) requires an `Idempotency-Key`. The idempotency record is inserted **inside the same transaction** as the write; they commit or abort together. |
| CC-6 | Same key + same request fingerprint → replay of the original result. Same key + different fingerprint → `422 IDEMPOTENCY_KEY_REUSED`. |
| CC-7 | Transaction callbacks contain no external side effects (outbox only), so driver retries are safe. |
| CC-8 | Ledger balance checks that gate actions (leave/remove/delete group) read Σ postings **inside the transaction**, and verify the cache agrees; disagreement locks the group. |
| CC-9 | **Permanent, compact deduplication (C13, final).** Idempotency records never expire and are never deleted — not by group purge, not by anonymization. Each record is compact (database design §3.7): `_id` = 128-bit hash of `userId + ":" + key`, a 128-bit request fingerprint and a small result reference (~100 bytes with index). It holds no user id, so it carries no personal data and can be kept indefinitely. An old retry therefore replays, never re-applies. |
| CC-10 | Defence in depth behind CC-9: permanent unique indexes on created expenses/settlements; optimistic `version` makes an old edit/delete retry fail with 409 instead of applying again; status-conditional transitions make an old confirm/cancel retry fail or replay. |
| CC-11 | **Refusals don't consume keys.** The idempotency record is inserted inside the transaction, so any refusal (validation, `409 POSSIBLE_DUPLICATE`, `409 EXPENSE_CONFLICT`, `423`) rolls it back: the same key can be sent again. **`confirmDuplicate` is not part of the request fingerprint**, so "Save anyway" after `POSSIBLE_DUPLICATE` resends the same key with `confirmDuplicate: true` and is the same operation (never `422`); a retry of a request that already succeeded replays it whatever the flag says. `clientShares` (optional, compared only) is also excluded from the fingerprint. |
| CC-12 | **Receipt uploads and removals are idempotent** (Phase 3): they require an `Idempotency-Key`; the fingerprint of an upload is method + path + SHA-256 of the uploaded bytes + declared type. A retry after success is answered from the record before any file is stored; a concurrent duplicate that loses the race deletes its own pending file and replays. |

---

## 13. Spending analytics definitions

| Metric | Formula |
|---|---|
| **My share** (consumption) | Σ my `shareMinor` over active group expenses + Σ my personal expenses |
| **I paid** (cash out) | Σ my `paidMinor` over active group expenses + personal expenses + confirmed **payments** I paid (net of confirmed reversals of those payments). Waivers move no money and are excluded. |
| **I owe / I'm owed** | Σ negative / positive ledger balances, per currency |
| **Category totals** | By category, using *my share* |
| **Month** | By `expenseDate` string, not `createdAt` |

Settlements and waivers are not spending. Waivers appear in balances and history ("Priya forgave ₹250") but never in cash-flow figures. Pending, rejected and cancelled settlements appear nowhere in analytics.
