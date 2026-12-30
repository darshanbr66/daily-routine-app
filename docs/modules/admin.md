# Admin Portal

For users with the role `admin`, at `/dashboard/admin`: Dashboard, Users,
Announcements ([announcements.md](announcements.md)) and Audit Log. The server
checks the role on every request; hiding pages in the browser is only for looks.

## Users

- Search matches every word in the first or last name, or part of the email.
  Search, filters, sort and page are in the address.
- **Blocked** and **inactive** both sign the user out at once and stop them from
  signing in; both need a reason (3 to 300 characters), which only
  administrators see. Nothing is deleted.
- Changing a role signs the user out too.
- Administrators can't change their own role or status, and one active
  administrator always remains. Changes run one at a time (`AdminLock`), so
  two administrators can't demote each other at the same moment.
- A change, the end of the sessions and the audit record are one transaction.
- Answers contain a fixed list of fields; passwords and tokens are never read.

The first administrator is made in the database: set `role` to `admin`.

## User Details

Ten tabs. All are read-only except for the account actions on Profile and
**Show content** on Notes. Search, filters and page are in the address.

| Tab | Shows |
|---|---|
| Profile | Account, activity counts, last activity, product emails, actions, devices |
| Tasks, Habits, Goals, Calendar, Routines | The user's items. Removed ones stay hidden, as for the user |
| Notes | Titles and labels; the text as described below |
| Shared | Notes shared by and with the user: with whom, permission, state, expiry, views |
| Savings | Dates, totals per year, extra balance, currency, reminder, both histories |
| Split & Settle | Counts only |

- "Last active" is the latest sign-in or session refresh, so it can be some
  minutes behind.
- Calendar starts with upcoming events. "Today" is the day in India.
- A habit's current streak doesn't restart after a missed day (that is how the
  Habits module counts), so the tab also shows the last completed day.
- **Shared never contains a link, a token or its last characters.** A link opens
  the note's text without the audit log knowing. Other recipients of a note
  shared with the user aren't shown either.
- Savings totals come from the Savings module's own functions, so they are the
  ones the user sees.
- Split & Settle follows `docs/split-settle/split-settle-security-architecture.md`
  §3.4: no amounts, names, descriptions or ids.

The queries are in `server/src/repositories/admin*.repository.js`, apart from
the modules' own.

## Solving a reported problem

| Problem | Look at | What an administrator can do |
|---|---|---|
| Can't sign in | Profile: status and reason | Activate or unblock. After 10 wrong passwords they have to wait up to 15 minutes, also after resetting the password |
| Account used by someone else | Profile: devices | Sign out everywhere, or block |
| No product emails | Profile: Product Updates | Nothing: only the user can agree or confirm the address |
| No savings reminder | Savings: reminder and its latest result | Nothing in the app; check the reminder job if there is no result |
| Savings amounts look wrong | Savings: totals and history | Explain; the user can undo entries, and the history keeps both |
| Someone can still open a note | Shared | Ask the owner to stop sharing |
| Split & Settle balance is wrong | Counts only | The operator's procedure (`split-settle-deployment.md`) |

What administrators did with an account is linked from its Profile.

### Not built, each needs its own decision

- Ending someone's note share. It needs a rule for telling the owner, and must
  go through the Shared module so the note's history records it.
- Lifting an email block after a bounce. Sending to a bad address again harms
  delivery for everyone; it should need proof that the address works.
- Restoring removed tasks, habits and goals. The data is still there, but the
  user has no such function either.
- Correcting savings or Split & Settle amounts. Both ledgers are append-only;
  corrections belong to the user or to the operator's procedure.

## Notes

The list shows titles, categories, dates and the number of attachments. The
text comes only with **Show content**, a separate request that is recorded
before the text is returned, every time. If it can't be recorded, the text isn't
shown. The record has the note's id, not its title or text. Search looks at
titles only, and attachments can't be opened.

## Audit log

Status and role changes, sign-outs, opened notes and every step of an
announcement: who, when, about whom, before and after, reason. The app has no
way to change or delete records.

## Dashboard

Months are calendar months in India. "New in 30 days" compares with the 30 days
before that.
