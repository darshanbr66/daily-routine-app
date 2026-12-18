# Notes Sharing

How a note owner shares a note, what each kind of access allows, and
the API behind it. Security design, threat model and limitations are in
[notes-sharing-security.md](notes-sharing-security.md).

## Two ways to share

The Share dialog (Notes → open a note → **Share**) offers two choices:

| Choice | Who gets in | Sign-in | Permissions |
|---|---|---|---|
| **Anyone with the link** | Whoever has the URL | None: no account, login, email check or code | Viewer or Editor (per link) |
| **Only people I add** | People the owner adds by account or email | App users sign in; others verify their email with a one-time code | Viewer, or Editor for people picked as registered accounts |

Both can be active on the same note at once. The dialog opens on the
choice the note already uses and shows a status badge on each (link
**Active/Expired**, number of people added).

### Anyone with the link (public links)

- **Viewer**: can view the note and download its shared attachments.
- **Editor**: can also edit the title and content and upload, replace and
  delete attachments (the same operations as registered editors, with
  the same 10-attachment and file-type limits).
- For Editor links the dialog shows: *"Anyone with this link can edit
  this note. Only share it with people you trust."*

The owner can:

| Action | Effect |
|---|---|
| Create link | Generates a new link and copies it. The full URL is shown **only at creation** (see below). |
| Copy link | Available while the URL is still on screen (in this browser tab). |
| Change permission | Viewer ⇄ Editor, applies to the next request made with the link. |
| Include attachments | When off, the link can't list, download or change attachments. |
| Expiry | Never, 1, 7 or 30 days; or keep the current one. An expired link can be turned back on by choosing a new expiry. |
| New link | Revokes the current link and creates a new one (rotation). |
| Revoke link | Turns the link off immediately and for good (with confirmation). |
| Status | Active / Expired, times opened, last opened, created, expiry. |

A note has at most one active public link. Revoked links stay in the
database (status `revoked`) so history records pointing at them remain
meaningful; they can never be reactivated.

**Why the link is shown only once:** the server stores a hash of the
link's secret, not the secret itself, so it cannot show the URL again.
The dialog keeps a newly created URL in memory for the browser tab (not
in storage), so it can be copied again until the page is reloaded. After
that the dialog shows a masked link (`/s/••••••••AbC9`, the last four
characters help tell links apart); use **New link** to get a copyable one.

### Only people I add (unchanged)

The existing restricted sharing: recipients picked from user search
(registered accounts, may be Editors) or typed emails (Viewers, verify
by emailed code). New recipients get an email invitation; app users also
find the note under **Shared → Shared with me**. **Stop sharing** ends
every recipient's access.

### Earlier "anyone with the link" share links

Before public links existed, the people share could be set to "Anyone
with the link" (always view-only). Such links **keep working**. The
dialog lists one under "Earlier view-only link" with Copy and **Stop this
link**. Choosing *Only people I add* and saving converts it into a
restricted share, as before. Earlier links that were configured as
"public + edit" stay view-only, as they have been since that
combination was refused.

## Opening a link

All links open at `/s/<token>`. The page shows the note, its attachments
(if shared) and the owner's name and avatar.

| Visitor | Role | Edit | Attachments | Activity & versions |
|---|---|---|---|---|
| Owner (signed in) | owner | yes | manage | yes, restore too |
| Public Editor link, anyone | editor | yes | manage (if shared) | no |
| Public Viewer link, anyone | viewer | no | download (if shared) | no |
| Registered editor via people share | editor | yes | manage (if shared) | yes |
| Other recipients via people share | viewer | no | download (if shared) | no |

Anonymous visitors don't get activity or version history: it contains
the names of the people on the note and past note text.

Changes saved through a public Editor link appear as
**Shared-link editor** in the history (the public page shows no banner
about this). Saves use the existing revision check: if someone
saved in between, the editor gets the conflict panel (review latest,
load latest, or save as the newest version) instead of overwriting.

## Audit history

All existing history stays append-only. Every record now has an
`actorType`:

| actorType | Who | `actor` | `actorName` |
|---|---|---|---|
| `user` | A signed-in, active account (owner, registered editor) | account id | the account's name |
| `shared_link` | Anyone editing through a public Editor link who isn't the owner | `null` | `Shared-link editor` |

- Records written before this field existed have no value and are read
  as `user` (they were all made by accounts).
- Shared-link records also store `link` (the public link used), the
  timestamp, the note revisions (`fromRevision`/`toRevision` for text
  changes, `meta.revision` for attachment changes) and the usual change
  details (title before/after, character counts, filenames, sizes).
- The note's `lastEditedBy` and archived versions record
  `actorType`/`authorType` the same way, so "Updated by Shared-link
  editor" and version authors are accurate.
- A signed-in user who is **not** the owner and edits through a public
  link is still recorded as *Shared-link editor*: the link, not their
  account, granted the access, and opening a stranger's link must not
  put the visitor's name in that stranger's history.
- The owner editing through their own link is recorded as themselves.
- The history UI labels shared-link entries with a **Not signed in**
  tag, and never shows them as "You".

### Device and request details of anonymous edits

When someone edits through a public Editor link and is recorded as
*Shared-link editor*, the server also records, from the request:

| Detail | Source | Kept |
|---|---|---|
| Device type (desktop / mobile / tablet) | `User-Agent` header | On the activity record (permanent, append-only) |
| Operating system and version | `User-Agent` | On the activity record |
| Browser name and **major** version | `User-Agent` | On the activity record |
| Approximate location | Local IP database only | Always "Not available": no free local database is installed, and no external service is used |
| IP address | `req.ip` (Express, honouring `TRUST_PROXY`) | Separate `NoteLinkEditIp` collection, **deleted after 30 days** |
| Time | Server clock (`createdAt`) | On the activity record |
| Public link | The link used (`link`) | On the activity record |

`actorType` stays `shared_link`. Nothing is recorded for owners or
registered users (their account identity is the record, as before).
Unrecognised or missing values are stored as `null` and shown as **Not
available**.

**Who sees it:** only the note owner, in the activity panel, as a
collapsed *Shared-link editor · device details* section under each
anonymous entry (edited date and time, device and OS, browser,
approximate location). Registered editors see the entries without
device details. Public link visitors can't open the history at all. The
IP is never returned by any API or shown in the app.

**Disclosure:** the public page tells anonymous editors, before they
edit, that their device type, operating system, browser and IP address
are recorded for the owner, and that the IP is deleted after 30 days.
The owner's Editor-link warning mentions it too.

New activity types: `link_created`, `link_permission_changed`,
`link_attachments_changed`, `link_expiry_changed`, `link_revoked`
(`meta.replaced: true` when revoked by creating a new link).

## API

All paths are under `/api/v1`.

### Owner (authenticated, owner only)

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/shares/note/:noteId/links` | — | The note's links, newest first (max 10), **without** token/URL |
| POST | `/shares/note/:noteId/links` | `{ permission: "view"\|"edit", includeAttachments?: boolean, expiresAt?: ISO\|null }` | `201`, the link **with** `token` and `url` (only time they're returned; `Cache-Control: no-store`). Revokes the previous active link. |
| PATCH | `/shares/links/:linkId` | any of `permission`, `includeAttachments`, `expiresAt` (`null` removes expiry; omitted keeps it) | The updated link |
| DELETE | `/shares/links/:linkId` | — | The revoked link |

Link object: `_id, note, permission, includeAttachments, expiresAt,
status ("active"|"expired"|"revoked"), isExpired, hint, opens,
lastOpenedAt, revokedAt, createdAt, updatedAt` (+ `token, url` on create).

Errors: `400` invalid input (permission other than view/edit,
non-boolean `includeAttachments`, past or invalid expiry, nothing to
update), `401` not signed in, `404` note/link not found or not the
owner's (also for other users' notes), `409` two links created at the
same moment.

The existing owner endpoints (`POST /shares`, `GET /shares/note/:noteId`,
`GET /shares/sent`, `DELETE /shares/:id`) are unchanged.

### Link holders (no authentication needed)

The existing `/shares/public/:token/...` routes serve both kinds of
links:

| Method | Path | Public Viewer | Public Editor |
|---|---|---|---|
| GET | `/shares/public/:token` | ✓ | ✓ |
| GET | `/shares/public/:token/attachments/:fileId` | ✓ (if shared) | ✓ (if shared) |
| PATCH | `/shares/public/:token/note` `{ title?, content?, baseRevision? }` | 403 | ✓ |
| POST | `/shares/public/:token/attachments` (multipart `file`) | 403 | ✓ (if shared) |
| PUT | `/shares/public/:token/attachments/:fileId` | 403 | ✓ (if shared) |
| DELETE | `/shares/public/:token/attachments/:fileId` | 403 | ✓ (if shared) |
| GET | `/shares/public/:token/activity`, `/versions`, `/versions/:rev` | 403 | 403 (owner only) |
| POST | `/shares/public/:token/versions/:rev/restore` | 403 | 403 (owner only) |
| POST | `/shares/public/:token/request-code`, `/verify` | 400 | 400 |

Activity items (`GET .../activity`) for the **owner** include
`actor.client` (`deviceType, os, osVersion, browser, browserVersion,
location`) on `shared_link` entries; nobody else gets it, and no
response contains the IP.

The view response gained `accessType` (`"link"` or `"share"`) and
`anonymousEditor` (true for public Editor visitors). `canViewActivity` is
false for anyone on a public link except the owner.

Change in behaviour for the editing and history routes: they no longer
use the `authenticate` middleware. The services decide, per link: people
shares still require a signed-in editor (`401` without one, as before),
public Editor links don't. A login token that is sent but invalid or
expired gets `401` (so the app refreshes the session) instead of being
treated as anonymous.

Errors for link holders: `404` unknown/invalid token or deleted note,
`410` expired link or link turned off by the owner, `403` not allowed by
the link's permission, `409 NOTE_CONFLICT` stale revision, `429` rate
limited.

## Client

| File | Role |
|---|---|
| `features/shares/components/ShareNoteDialog.jsx` | Dialog: access choice, people sharing form |
| `features/shares/components/PublicLinkPanel.jsx` | Public link: create, copy, permission, expiry, revoke |
| `features/shares/components/AccessOption.jsx` | Selectable card used by both panels |
| `features/shares/lib/linkSharing.js` | Pure rules and wording (unit-tested) |
| `features/shares/lib/deviceMetadata.js` | Device-details rows, "Not available" fallbacks (unit-tested) |
| `features/shares/components/note/ActivityPanel.jsx` | Owner's expandable device details |
| `features/shares/hooks/useShares.js` | `useNoteLinks`, `useCreateNoteLink`, `useUpdateNoteLink`, `useRevokeNoteLink` |
| `features/shares/api/share.api.js` | Link API calls; editing uses the public client when not signed in |
| `features/shares/components/SharedNoteView.jsx` | Public page (no banner for Editor links) |

## Tests

- Server: `npm run test:links` (`test/requestMetadata.test.js` for
  User-Agent/IP/proxy handling, and `test/noteLinks.suite.js` on
  standalone MongoDB and on a replica set). The existing `test:standalone` /
  `test:replset` suites cover people sharing and must keep passing.
- Client: `npm run test:unit` (`src/features/shares/lib/*.test.js`).
