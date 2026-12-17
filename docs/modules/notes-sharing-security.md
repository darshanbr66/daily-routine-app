# Notes Sharing — Security

Security design of note sharing, with the focus on public links
("Anyone with the link", Viewer or Editor). Feature and API description:
[notes-sharing.md](notes-sharing.md).

## Principle

A public link is a bearer credential: **whoever has the URL has the
link's permission**, with no account, login or code. Everything below
protects the link itself, limits what it can reach, and records honestly
what was done with it.

## Tokens

| | Public links (`NoteShareLink`) | People-share links (`Share`, existing) |
|---|---|---|
| Generation | `crypto.randomBytes(32)` (OS CSPRNG), base64url, 43 chars, 256 bits | `crypto.randomBytes(24)`, 32 chars, 192 bits |
| Stored | **Only** `sha256(token)` (unique index), plus the last 4 characters as a display hint | The token itself (unchanged, so existing invitations keep working) |
| Shown to owner | Once, in the create response (`Cache-Control: no-store`) | Always (dialog, "Shared by me") |
| Lookup | By hash of the presented token | By token |

- The URL never contains the note id or any other internal id, and a
  link's id, hash or note id can't be used as a token (tested).
- SHA-256 without a salt or pepper is sufficient here: the input is 256
  random bits, so a stolen hash can't be reversed or brute-forced, and
  no server secret is involved (nothing to leak or rotate).
- The two token lengths never overlap, so a public-link token is never
  looked up as a share token or vice versa.

## Checks on every request

Each request made with a link (view, attachment download, edit, upload,
replace, delete, history) re-reads the link from the database and
checks, in the service layer:

1. The token resolves to a link (`404` otherwise).
2. The link is not revoked (`410`) and not expired (`410`).
3. The caller's permission: the link's permission for public links; the
   signed-in account, its active status and its recipient/editor status
   for people shares.
4. For attachment operations: attachments are shared on the link
   (`403`/`404` otherwise).
5. The note is loaded by `{ _id: link.note, user: link.owner }`, and an
   attachment must belong to that note.

Because nothing is cached, **revoking, expiring, changing permission or
turning attachments off takes effect on the very next request**,
including attachment downloads and uploads. Uploads are checked before
the file is read (middleware) and again by the service after it.

Permissions are enforced on the server only; the UI just hides what the
server would refuse.

## What a public link can and can't reach

Can:
- The one note it was created for: title, content, category, colour,
  last update, attachments (if shared).
- The owner's display name and avatar (as for existing public links).
- Editor links: change title and content, manage attachments of that
  note.

Can't:
- Other notes or attachments (by note id or file id), the notes API, or
  any route other than `/shares/public/:token/...`.
- Owner or recipient emails, account ids, note id, link id.
- Activity history or versions (they contain people's names and past
  text), version restore.
- Category, colour, pin, owner (`user`), sharing settings or the link
  itself: the edit endpoint accepts only `title`, `content` and
  `baseRevision`; anything else is ignored. Link management requires the
  owner's signed-in account (`401` / `404` for anyone else).
- The email-code endpoints (`400`).

Editor input goes through the same validation as owner edits: title
required, max 150 characters; content sanitized to the rich-text
allow-list (`utils/richText.js`, `sanitize-html`) and limited to 100,000
characters; request bodies over 640 KB are refused with `413`; uploads
limited by type and size (`upload.middleware.js`).

## Rate limiting and brute force

Applied per client IP to every `/shares/public/:token/...` route (see
`TRUST_PROXY` in `app.js` for how the IP is determined behind a proxy):

| Limiter | Window | Limit | Counts |
|---|---|---|---|
| `shareLinkLimiter` | 15 min | 600 | every request |
| `shareLinkFailureLimiter` | 15 min | 30 | only `404`/`410` answers (unknown, revoked, expired links) |

Plus the existing limits on code requests (10) and code verification
(30). Once the failure limit is reached the IP gets `429` for every
link until the window passes, valid links included.

With 256-bit tokens, guessing is infeasible regardless of rate (2^256
possibilities); the failure limiter is defence in depth and keeps
enumeration noise down.

## Tokens in logs

- Server request logs (`morgan`) use `redactUrl`: `/shares/public/<token>`
  is logged as `/shares/public/[redacted]`.
- Error logs only ever print error objects, never request URLs.
- Browser console logs from the API client go through the same
  redaction (`client/src/lib/redactUrl.js`); requests made without a
  session use a client that doesn't log.
- Tokens are never written to the activity log, note history, GridFS
  metadata (the link's id is used) or `localStorage`.

## Audit attribution

- Anonymous link edits are recorded with `actorType: "shared_link"`,
  `actor: null`, `actorName: "Shared-link editor"` and the link's id.
  They are never attributed to an account, and the UI marks them **Not
  signed in**.
- A signed-in non-owner using a public link is recorded the same way
  (the link granted the access; recording their account would also
  reveal their identity to a stranger without their knowledge).
- The owner using their own link is recorded as the owner.
- Registered users acting through people shares keep their account
  identity, as before.
- An `actor` is required for every `user` record (schema-enforced);
  only `shared_link` records may omit it.
- Records stay append-only (`models/immutable.js`); link management is
  recorded too (`link_created`, `link_permission_changed`,
  `link_attachments_changed`, `link_expiry_changed`, `link_revoked`).
- A login token that is sent but expired gets `401` rather than being
  treated as anonymous, so an owner whose session lapsed is never
  recorded as a shared-link editor.

## Device and request metadata (anonymous edits)

What is recorded for each anonymous public-link edit, and why each item
is safe to keep: see the table in
[notes-sharing.md](notes-sharing.md#device-and-request-details-of-anonymous-edits).

**Free and local only.** `server/src/utils/requestMetadata.js` parses
the `User-Agent` header with built-in string matching (no dependency, no
external service). Location needs a local, free IP database; none is
installed, so location is recorded as unavailable (`null`) rather than
guessed. No paid API, subscription or network call is involved.

**IP address.**
- Taken from `req.ip` only. Express derives it from the socket, or from
  `X-Forwarded-For` only for the number of proxy hops `TRUST_PROXY`
  trusts (1 on Render). The code never reads `X-Forwarded-For`,
  `X-Real-IP` or similar headers itself, so a client can't choose the
  recorded IP; addresses a client prepends to the header are ignored.
- Missing or invalid -> not recorded.
- Stored in `NoteLinkEditIp` (note, link, activity ids, IP), never on
  the activity record, never in any API response, the app or logs.

**Retention policy.** IP addresses are kept for **30 days**
(`IP_RETENTION_DAYS`), then removed by MongoDB's TTL monitor (it runs
about once a minute). They are also removed immediately when the note
is deleted. Their purpose is abuse investigation (for example, a link
being used to vandalise notes) by the service operator; they are not
shown to note owners.

**Minimal device data.** Device class, OS name/version, browser name
and major version only. No fingerprinting: no screen size, fonts,
language, time zone, plugins, canvas or client hints, nothing stored on
the visitor's device, and no GPS or browser location prompt.

**Visibility.** Device details reach only the note owner (activity
items for the owner). Registered editors, public link visitors and
signed-in strangers never receive them; anonymous visitors can't open
the history at all.

**Append-only.** Device details are written once with the activity
record and are covered by the same protections (no update, no
per-record delete). The IP collection is separate precisely so that
retention can delete IPs without ever modifying the audit log.

**Not identity.** A user agent is whatever the browser (or a script)
claims, and IPs are shared (offices, mobile carriers, VPNs) and
reassigned. The app labels these entries "Shared-link editor · Not
signed in" and says the details describe a device, not who made the
edit. Never treat them as proof of who edited.

## Concurrency

- Saves carry `baseRevision`; a stale save is rejected with `409
  NOTE_CONFLICT` and the latest text. Parallel saves from the same
  revision: exactly one wins (tested with anonymous editors).
- One active link per note is enforced by a partial unique index; two
  simultaneous "create link" requests give one link and a `409`.
- On a replica set (Atlas) a link change and its activity record commit
  in one transaction; on a standalone server they are written in a safe
  order (revoke before create, so there are never two active links).

## Threat model

| Threat | Mitigation |
|---|---|
| Guessing or enumerating links | 256-bit random tokens; per-IP limit on failed lookups |
| Database dump used to open notes | Only token hashes are stored for public links |
| Link leaked or forwarded too widely | Owner revokes (immediate) or rotates with **New link**; optional expiry |
| Leak through logs | Tokens redacted from server and client logs |
| Link used to reach other data | Every query scoped to the link's note and owner; no history, ids or emails exposed |
| Anonymous editor vandalises the note | Every change is archived as a version (owner can restore) and recorded in history; owner can downgrade to Viewer or revoke at once |
| Editor escalates (ownership, sharing, category…) | Edit endpoint takes title/content only; link management is owner-only |
| Malicious content (XSS) | Content sanitized server-side to an allow-list, rendered with the existing sanitizing renderer |
| Oversized or malicious uploads | Existing type and size limits, attachment cap, checked before the file is read |
| Impersonation in history | Anonymous edits are labelled "Shared-link editor", never a person |
| Spoofed IP in the audit trail | IP taken only from `req.ip` under `TRUST_PROXY`; forwarding headers never read directly |
| Over-collection of personal data | Coarse device data only, no fingerprinting or GPS; IP deleted after 30 days and on note deletion; owner-only visibility |

## Limitations

- **Possession is the only check.** Anyone who obtains an Editor link,
  for example through a forwarded message, browser history, a shared
  screen or a referrer, can edit until the link is revoked or expires.
  The dialog warns about this; use expiry for temporary access.
- **Individual anonymous editors can't be told apart**: all appear as
  "Shared-link editor". If accountability per person matters, use *Only
  people I add* with registered editors.
- **The URL can't be retrieved later.** Only its hash is stored. The
  dialog keeps a new URL in memory for the current browser tab; after
  that, create a new link (which revokes the old one).
- **People-share tokens are still stored in plain text**, as before.
  Hashing them would make every existing invitation unrecoverable for
  owners (they copy those links from the dialog and "Shared by me"), so
  they were left unchanged. Public links are hash-only.
- **Rate limits are per process and per IP**, in memory. With several
  server instances each enforces its own count; many IPs together can
  exceed the failure limit (the token size still makes guessing
  infeasible).
- **Referrer**: links clicked inside a note send only the site's origin
  to other sites (the browser's default `strict-origin-when-cross-origin`
  policy), not the `/s/<token>` path.
- Public links can't be emailed from the app; owners copy them. Email
  invitations remain part of *Only people I add*. The older ability to
  "notify people" about a view-only anyone-with-the-link share is no
  longer offered in the dialog (existing such shares keep working).
- Public links don't appear in **Shared → Shared by me**; they are
  managed from the note's Share dialog.
- Device details are only as truthful as the `User-Agent` header, which
  any client can set. Windows 11 reports itself as Windows 10 ("10/11"),
  and iPads in desktop mode report as a Mac (recorded as desktop macOS).
- Approximate location is always "Not available" until a free local IP
  database is added (`locateIp` in `requestMetadata.js` is the place).
- If `TRUST_PROXY` doesn't match the real proxy setup, the recorded IP is
  the proxy's address (too few hops trusted) or can be influenced by the
  client (too many). It defaults to 1 on Render and none elsewhere.
- IP records exist only for edits made after this feature shipped;
  there is no way to view them in the app.
