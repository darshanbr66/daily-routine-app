# Savings email reminders

One email a day, at the user's chosen time in India, when today's challenge
entry isn't fully funded. Off until the user turns it on in Savings.

## Production setup (required)

Nothing is sent until an outside scheduler runs the job. On the VPS, in the
crontab of the user that runs the API (`crontab -e`):

```cron
*/5 * * * * cd /path/to/server && /path/to/node scripts/savings-reminders.js >> /path/to/logs/savings-reminders.log 2>&1
```

- Use absolute paths (`which node`); cron has a minimal `PATH`.
- Keep the 5-minute interval: reminder times are in 5-minute steps.
- The machine's time zone doesn't matter, its clock must be right (NTP).
- The job reads `server/.env`: `MONGO_URI`, `CLIENT_URL` (the Vercel URL)
  and the Resend settings the API already uses (`docs/10_Deployment.md`).
- One host is enough. Two are safe: a reminder is still sent once.

First run it by hand: `node scripts/savings-reminders.js --dry-run` counts
who would be considered, and writes and sends nothing.

Check the Resend plan's daily limit against the number of users: the free
plan sends 100 emails a day (3,000 a month), all of the app's emails together.

## Rules

- "Today", the day number and the amount come from the date in India
  (`challenge.indiaNow`). Only today's entry matters: days saved ahead or
  missed earlier change nothing.
- The day number and amount count from the user's start date. Without one,
  from 1 January. Nothing is sent before the challenge starts.
- Complete means ticked, or funded in full from Extra Savings.
- The year is the current one (2027 to 2100), or only the year the user chose.
- A missed run is caught up later the same day, never after midnight.
- Only active accounts with `User.isEmailVerified`. Nothing else in the app
  sets that field, so the reminder settings confirm the account's own
  address with a 6-digit code (10 minutes, 5 tries, 5 codes an hour). An
  account email that isn't exactly one address gets nothing.

## Copy Code

Emails can't run scripts, so the confirmation email's Copy Code button opens
`CLIENT_URL/copy-code#<ticket>`, where a button copies the code. The ticket is
random and stays in the fragment, which is never sent to a server. The page
posts it to `/reminders/email-code/view`. The database has only the ticket's
hash and the code encrypted with the ticket. It works until the code expires,
is used or replaced, or is out of tries. Confirming still needs the signed-in
account.

## Delivery records (`savings_reminders`)

Unique by user, challenge and day; creating the record is the claim to send.

| Status | Meaning |
|---|---|
| `sending` | Claimed, email on its way |
| `sent` | Accepted by Resend |
| `retry` | Not sent; tried again after 5, 10, 20, 40 minutes, 5 attempts in all |
| `failed` | Refused for good, out of attempts, or the day ended |
| `unknown` | May have been accepted but the answer was lost. Not sent again: a gap is better than a duplicate |

Each reminder is sent with its record's id as Resend's idempotency key, so
retrying after an error at Resend can't deliver it twice.

## Link and login

The button opens `CLIENT_URL/dashboard/savings?year=YYYY`, with no user or
token in it. Signed-out users go through login and back; only the Savings
page and a four-digit year can be returned to (`lib/returnPath.js`).
