# Savings: where every rupee is counted

Day N of a year's challenge has a fixed target of N rupees. The target never
changes: not when more is saved, not when an earlier day is missed.

For each day, `amount = contributionAmount + extraAmount + outstandingAmount`:

| Field | Meaning |
|---|---|
| `amount` | The fixed target |
| `contributionAmount` | New money in the target (a tick pays whatever is missing) |
| `extraAmount` | Money moved into the target from Extra Savings |
| `outstandingAmount` | Still missing; the day is saved only at 0 |
| `additionalAmount` | On top of the target, not part of the sum above |

## Selecting days in the chart

- The year's first day is saved at once.
- With other days already saved, another day is saved only after a Yes.
- A saved day is unsaved at once, never with a question. Its Extra Savings
  part goes back to the balance.

Partly funded days don't count as saved here. The rule is `clickDay` in
`client/src/features/savings/lib/daySelection.js`.

## Additional amounts

They are added with "Add amount" above the chart, never by clicking a day.
A saved day can take any number of further amounts. Each is its own
`SavingsEvent` (`additional`), and is corrected by an `additional_reversed`
event, never by a change. They don't count towards the challenge total,
percentage, outstanding amount or Extra Savings balance; the summary reports
them as `additionalAmount`. Unsaving a day takes back its target only.

## Outstanding

The summary's `outstandingAmount` and `outstandingDays` cover the days up to
today in India, today included. It is worked out from the entries, not stored,
so it can't drift. Extra Savings can be used for an outstanding day at any time.

## API (under `/api/v1/savings`)

| Request | Purpose |
|---|---|
| `GET /years/:year/entries/:day` | One day and the transactions it is made of |
| `POST /years/:year/entries/:day/additional` | `{ amount }`; needs an `Idempotency-Key`; 409 unless the day is saved |
| `POST /additional/:id/reversal` | Correct an additional amount, once |

Extra Savings ledger lines carry `source` and `destination`: `outside`,
`extra_savings` or `day`.

Deploy the API before the client: the page reads the new fields.
