# Backend API

Everything is under `/api/v1`. Answers are `{ success, data }`; lists add
`pagination: { page, limit, total, pages }`; errors are `{ success: false, message }`.

This page covers accounts, administration and announcements. Other modules
have their own page in `docs/modules/`.

## Email preferences (signed in)

| Route | Purpose |
|---|---|
| `GET /email-preferences` | `{ productUpdates, email, emailVerified, suppressed }` |
| `PATCH /email-preferences` | `{ productUpdates: true or false }` |
| `POST /email-preferences/code` | Email a 6-digit code to the account's own address |
| `POST /email-preferences/confirm` | `{ code }` |

## Admin (administrators only)

401 without a session, 403 for other users, 400 for an invalid id or an
unknown filter, 404 for an unknown user. At most 60 changes a minute per
administrator. Rules: [modules/admin.md](modules/admin.md).

| Route | Purpose |
|---|---|
| `GET /admin/dashboard` | Totals, new registrations, registrations by month |
| `GET /admin/users` | `search, role, status, sort, page, limit` (25, at most 100) |
| `GET /admin/users/:id` | Account details |
| `GET /admin/users/:id/{tasks,habits,goals,events,notes,routines}` | One page (20); notes without their text |
| `GET /admin/users/:id/overview` | Counts of every module and the last activity |
| `GET /admin/users/:id/shares` | `direction` (`sent`, `received`), `state`, `search`; never a link |
| `GET /admin/users/:id/savings` | Dates, totals per year, extra balance, reminder |
| `GET /admin/users/:id/savings/history` | `type` (`challenge`, `extra`), `year` |
| `GET /admin/users/:id/split` | Counts only |
| `POST /admin/users/:id/notes/:noteId/content` | The text of one note; recorded first |
| `PATCH /admin/users/:id/status` | `{ status, reason }` |
| `PATCH /admin/users/:id/role` | `{ role }` |
| `GET /admin/users/:id/sessions` | Signed-in devices |
| `DELETE /admin/users/:id/sessions[/:sessionId]` | Sign out everywhere, or one device |
| `GET /admin/audit` | `action, actor, user, from, to, page, limit` |
| `/admin/announcements...` | [modules/announcements.md](modules/announcements.md) |

## Public

| Route | Purpose |
|---|---|
| `GET /announcements/images/:key` | An image in an announcement |
| `POST /announcements/unsubscribe/:token` | Unsubscribe, also one-click from mail apps |
| `GET /announcements/unsubscribe/:token` | Opens the website's page; changes nothing |
| `POST /webhooks/resend` | Signed delivery events from Resend |
