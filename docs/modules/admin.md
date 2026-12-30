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
