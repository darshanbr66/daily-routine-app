# Savings: where every amount is counted

Day N of a year's challenge has a fixed target of N. The target never changes:
not when more is saved, not when an earlier day is missed. The chart shows plain
numbers; every other amount carries the user's currency.

For each day, `amount = contributionAmount + extraAmount + outstandingAmount`:

| Field | Meaning |
|---|---|
| `amount` | The fixed target |
| `contributionAmount` | New money in the target (a tick pays whatever is missing) |
| `extraAmount` | Money moved into the target from Extra Savings |
| `outstandingAmount` | Still missing; the day is saved only at 0 |
| `additionalAmount` | On top of the target, not part of the sum above |

## Start date

A challenge starts on the day the user chooses (`savings_plans`) and ends on
31 December of the same year. Day N is counted from that day, so a later start
means fewer days (1 February 2027: 334). Later years run from 1 January.

Pending and outstanding days go by the challenge date (`date`). Months don't,
see below. When a day was really saved is kept apart (`savedAt`, and `at` in the
history), and the history shows both dates.

- Nothing can be saved before a date is chosen (409). It can be any day from
  1 January 2027, past or future.
- The first entry, a tick or money from Extra Savings, locks the date in the
  same transaction. Unsaving that day doesn't unlock it.
- People who had entries before this existed have no plan and keep 1 January.
- A challenge's id is `daily-savings-2027`, or `daily-savings-2027-01-05` when
  it starts on another day than 1 January.

## Months

A month's total is the money recorded in that month in India, whichever days it
is for: ticks, Extra Savings used for a day, and additional amounts. The rule is
`creditMonth` in `challenge.js`:

- Before the challenge's year begins, money counts in the challenge's first month.
- Otherwise it counts in the month it was recorded in. If that month isn't part
  of the challenge (a 2027 day saved in January 2028), it is listed as well.
- Undone money leaves the month it was counted in. A deposit to Extra Savings
  counts in no month until it is used.

Months are worked out on each read from the stored times (`credits` of an
entry), so the timestamps stay as they are and old records need no migration.

## Currency

`savings_settings` has the user's currency; without a record it is INR. It only
changes how amounts are shown. Nothing is converted, and no amount is stored
with a currency. To add one, extend `SavingsSettings.js` and the client's
`lib/currency.js`.

## Pending days

The header counts the days before today that aren't saved, in the challenge
being viewed, with their dates (`lib/pending.js`). Today isn't pending yet,
though it is part of the outstanding amount. Only saving a day removes it.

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
| `PUT /start-date` | `{ startDate }`; 409 once something was saved |
| `PUT /currency` | `{ currency }`, e.g. `USD`; `GET /years` returns it |
| `GET /years/:year/entries/:day` | One day and the transactions it is made of |
| `POST /years/:year/entries/:day/additional` | `{ amount }`; needs an `Idempotency-Key`; 409 unless the day is saved |
| `POST /additional/:id/reversal` | Correct an additional amount, once |

Extra Savings ledger lines carry `source` and `destination`: `outside`,
`extra_savings` or `day`.

Deploy the API before the client: the page reads the new fields. A page that
finds an older API says Savings is being updated (`lib/apiVersion.js`). All API hosts
must run the same commit, as older code doesn't know chosen start dates.
