# Split & Settle — financial calculation engine

Pure CommonJS modules: no Express, MongoDB, React, clock, environment or
randomness. The same input always gives the same output. The normative
rules are in
[`docs/split-settle/split-settle-financial-rules.md`](../../../../../docs/split-settle/split-settle-financial-rules.md);
this file explains how the code implements them.

| Module | Responsibility |
|---|---|
| `currencies.js` | Currency registry (exponent, symbol, locale, max). Only INR is enabled. |
| `money.js` | Text ⇄ integers: `parseMoney`, `formatMoney`, `parseShareUnits`, `parsePercentBps` |
| `allocate.js` | The **only** rounding function (largest remainder) |
| `splitMethods.js` | equal, exact, percentage, shares, itemized → `computeSplit` |
| `payers.js` | `validatePayers`, `splitPaymentEqually`, `computeNets` |
| `netting.js` | Ledger entries: `computeEdges` (pairwise decomposition §5.2), `entryFromNets`, `negateEntry` (reversals), `assertEdgesMatchPostings` (N-1, N-2). Added in Phase 3 |
| `validate.js` | Shared validation helpers and limits |
| `index.js` | Public API, `computeExpense`, `assertClientSharesMatch` |

Errors are `SplitError` (`server/src/utils/split/SplitError.js`) with
`status`, `code`, `message` and `details`.

## Money representation

- Amounts are integers in minor units (paise): ₹12.50 = `1250`, checked
  with `Number.isSafeInteger`. Per expense: `1 ≤ amountMinor ≤ 1_000_000_000`
  (₹1 crore).
- Products that can exceed 2^53 (`amount × weight`) are computed with
  **BigInt** and converted back only after division.
- Sums are taken with BigInt (`sumBig`) and converted back with a
  safe-integer check.
- Never used on money: `parseFloat`, `toFixed`, `× 100` / `÷ 100`, or
  `Math.round/floor/ceil/trunc`. `npm run check:money` enforces this.

## Parsing (string-based, never rounded)

```
parseMoney(text):
  trim → strip a leading currency symbol → remove spaces and ","
  match ^(0|[1-9]\d{0,11})(\.\d{1,e})?$         (e = currency exponent)
  minor = BigInt(whole) × 10^e + BigInt(fraction padded to e digits)
  require 1 ≤ minor ≤ maxMinor
```
- Too many decimals (`"12.345"`) → `INVALID_AMOUNT`. The value is never
  rounded.
- Zero or over the maximum → `AMOUNT_OUT_OF_RANGE`.
- Shares (`"1.5"` → 150 units) and percentages (`"33.33"` → 3333 bps)
  use the same decimal parser with exponent 2.

## Rounding: largest remainder (Hamilton)

```
W = Σ w_i                  num_i = total × w_i          (BigInt)
q_i = floor(num_i / W)     r_i = num_i mod W
R = total − Σ q_i          (0 ≤ R < number of positive weights)
+1 to the first R members with w_i > 0 ordered by (r_i DESC, memberId ASC)
```

Guarantees, each checked by a property test:
- Σ = total.
- Each share is `floor(exact)` or `floor(exact) + 1`.
- A zero weight gets 0.
- Input order doesn't matter.
- Equal weights differ by at most 1.
- A strictly larger weight never gets less.
- Scaling all weights by an integer factor changes nothing.

**Tie-break:** equal remainders go to the smaller member id. The
comparison is plain code-unit order (`a < b`), which is ObjectId hex
order, never locale order. On a tie, the smaller id gets the extra
minor unit. In a discount, that means the smaller id gets the extra
paisa of the *deduction*.

## Split methods

| Method | Weights / rule | Rejected when |
|---|---|---|
| equal | 1 per participant | empty, > 50, duplicates |
| exact | entered amounts, used as-is | Σ ≠ amount (`SPLIT_TOTAL_MISMATCH`), any amount 0 |
| percentage | basis points (10000 = 100%) | Σ ≠ 10000 (`PERCENT_TOTAL_MISMATCH`), bps ∉ 0…10000 (`INVALID_PERCENT`) |
| shares | share units (100 = 1 share, 0.01 precision) | units ∉ 0…100000 or all 0 (`INVALID_SHARE_UNITS`) |
| itemized | see below | totals, discount, consumers |

- 0% or 0 shares means "not participating" (the user's explicit
  choice). That member is not listed in the result and gets no warning.

### Minimum-share rule (financial rules §3.0)

Every **included** participant must receive at least 1 paisa. If any
included participant's computed share would be 0, the whole split is
rejected with `422 AMOUNT_TOO_SMALL_FOR_PARTICIPANTS`:

```
details: { amountMinor, participantCount, zeroShareMemberIds, minimumAmountMinor? }
```

- `finalizeShares` checks this after the single `allocate` call. The
  engine never returns a 0 share, never removes an included participant
  and never changes the amount, the weights or the rounding to make the
  split fit.
- "Included" means: equal, every listed participant; exact, every entry;
  percentage, `bps > 0`; shares, `shareUnits > 0`; itemized, every
  member with `shareUnits > 0` on at least one item.
- Equal split is rejected exactly when `amountMinor < participants`
  (`minimumAmountMinor = participants`). The other methods can be
  rejected even with more paise than people: 0.01% of ₹1, a 0.01-share
  member, a 1-paisa item shared by two, or a discount that absorbs a
  whole subtotal. A member with a 0 item subtotal also gets 0 tax/tip,
  because adjustments are proportional to subtotals.
- `ZERO_SHARE_DROPPED` no longer exists.

### Itemized, with tax, service, tip and discount

```
1. itemShares = allocate(item.amountMinor, consumer shareUnits (default 100), consumers)
2. subtotal_u = Σ itemShares_u            S = Σ item amounts
3. E = tax + service + tip − discount
4. E < −S                → DISCOUNT_TOO_LARGE
5. amountMinor ≠ S + E   → ITEMIZED_TOTAL_MISMATCH
6. E ≥ 0: share_u = subtotal_u + allocate(E, subtotals)_u
   E < 0: share_u = subtotal_u − allocate(−E, subtotals)_u
```

Tax, service, tip and discount are **netted into one amount and
distributed once**, in proportion to each person's item subtotal (not
per head, not per item). The UI must say so and show subtotal,
adjustment and final share per person (financial rules §3.5 IP-1–IP-6).
Allocating each charge separately would round up to four times per
person, and could round a charge and a discount in opposite directions.
Shares can't go negative: `allocate(−E)_u ≤ ceil(−E·s_u/S) ≤ s_u` when
`−E ≤ S`.

`details.members[]` reports `subtotalMinor` and the signed
`adjustmentMinor` per person.

## Payers and nets

- Payers: 1–10, unique, each `paidMinor ≥ 1`, and `Σ paidMinor = amountMinor`
  exactly, else `PAYER_TOTAL_MISMATCH`.
- `splitPaymentEqually` uses `allocate`. If `amountMinor < payers`, it
  throws `422 AMOUNT_TOO_SMALL_FOR_PAYERS`
  `{ amountMinor, payerCount, minimumAmountMinor }`; no selected payer
  is ever dropped. It returns `{ payers, warnings: [] }`.
- Explicit unequal contributions go through `validatePayers`: each
  `paidMinor ≥ 1`, Σ = amount, nothing redistributed.
- `net_m = paid_m − share_m`, sorted by member id, with Σ net = 0
  asserted. Positive means the group owes this member.

## Validation and error codes

| Status | Codes |
|---|---|
| 400 | `VALIDATION_ERROR`: wrong shape or type, unknown fields, list limits, bad member ids, unknown split method |
| 422 | `AMOUNT_TOO_SMALL_FOR_PARTICIPANTS`, `AMOUNT_TOO_SMALL_FOR_PAYERS`, `INVALID_AMOUNT`, `AMOUNT_OUT_OF_RANGE`, `SPLIT_TOTAL_MISMATCH`, `PAYER_TOTAL_MISMATCH`, `PERCENT_TOTAL_MISMATCH`, `INVALID_PERCENT`, `ITEMIZED_TOTAL_MISMATCH`, `INVALID_SHARE_UNITS`, `DISCOUNT_TOO_LARGE`, `DUPLICATE_MEMBER`, `ITEM_WITHOUT_CONSUMER`, `CURRENCY_NOT_ENABLED`, `SPLIT_RECALCULATION_MISMATCH` |
| 500 | `ENGINE_INVARIANT_VIOLATION`: a guarantee failed (a bug). Nothing is stored. |

Unknown fields are rejected, so a typo can't be silently ignored.

Limits:
- 50 participants;
- 10 payers;
- 100 items;
- 50 consumers per item;
- member ids of 1–64 characters from `[A-Za-z0-9_-]`;
- item labels of 1–100 characters.

Group-dependent checks are not part of the engine. They belong to the
expense service in a later phase:
- `MEMBER_NOT_IN_GROUP`;
- `MEMBER_INACTIVE`;
- `CURRENCY_MISMATCH`;
- `INVALID_DATE`.

## Tests

```
npm run test:split-engine    # money-code check + unit, property and vector tests
npm run split:vectors        # regenerate test/split/fixtures/split-vectors.json after a reviewed change
SPLIT_PROPERTY_RUNS=20000 SPLIT_PROPERTY_SEED=7 node --test test/split/properties.test.js
```

The golden vectors in `test/split/fixtures/split-vectors.json` are for a
future client preview engine (ADR-011). They are input → expected output
pairs:
- worked examples;
- seeded random cases (those the minimum-share rule rejects are error
  vectors);
- parser tables;
- error codes, with `expectedDetails` for the two minimum-share errors;
- `splitPaymentEqually` cases.

Fixture `version: 2` introduced the minimum-share rule; a client engine
built against version 1 (zero shares dropped) is out of date.
