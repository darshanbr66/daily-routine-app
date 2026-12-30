# Server integration tests

Runs the real Express app (routes, middleware, services, models) against
a throwaway in-memory MongoDB. No other service is needed.

```bash
cd server
npm test                  # both topologies, one after the other
npm run test:standalone   # standalone MongoDB: no transactions
npm run test:replset      # single-node replica set: transactions on (like Atlas)
npm run test:links        # public Viewer/Editor note links, both topologies
npm run test:auth         # email transport + forgot/reset password only
```

The first run downloads a MongoDB binary (~100 MB, cached in
`node_modules/.cache/mongodb-memory-server`). Each topology takes about
a minute.

## Files

| File | Purpose |
|---|---|
| `standalone.test.js`, `replset.test.js` | Entry points: pick the topology, then run the suite |
| `collab.suite.js` | The tests (notes, sharing, activity, versions, concurrency, auth) |
| `noteLinks.test.js`, `noteLinks.replset.test.js` | Entry points for the public-link suite (own process, so its rate limits don't affect the others) |
| `noteLinks.suite.js` | Public "Anyone with the link" Viewer/Editor links |
| `requestMetadata.test.js` | User-Agent parsing, client IP and trusted-proxy handling (no database) |
| `email.test.js` | What counts as one valid email address (no database) |
| `savings/startDate.test.js` | Savings: choosing, changing and locking the challenge's start date; existing users |
| `savings/months.test.js` | Savings: which month money counts in, by when it was recorded; the currency setting |
| `savings/additional.test.js` | Savings: several transactions for one day, outstanding amounts |
| `mail.test.js` | The mailer with a fake Resend API: sender, recipients, headers, failures, rate limit, missing configuration |
| `emailFlows.test.js` | Savings code, note invitation and code, Split invite, through the real mailer and a fake Resend API |
| `passwordReset.test.js` | Forgot/reset password end to end, with the real mailer and a fake Resend API |
| `helpers/isolation.js` | Test environment and database safety checks |
| `helpers/fakeResend.js` | Stands in for Resend's API in the test process (checks the key, records messages, no network) |

## Isolation

The tests can never reach production or a real mailbox:

- `MONGO_URI` is removed from the environment and `.env` is never loaded.
- The suite starts its own MongoDB on `127.0.0.1` and refuses any
  database address that isn't on this machine (`assertLocalDatabase`).
- JWT secrets are fixed test values.
- Email never leaves the machine: there is no Resend key in the test
  environment, most suites replace the mailer, and the email tests
  replace Resend's API with a fake that records messages.
- Each run gets a new, empty database, deleted afterwards.

## What it covers

- **Collaboration:** viewer/editor/owner roles, editor-only routes,
  activity for every action type, actor taken from the token.
- **Versions:** created on change only, compare, owner-only restore.
- **Concurrency:** stale `baseRevision` returns 409 `NOTE_CONFLICT`;
  parallel saves give one winner.
- **Attachments:** limit, replace, and delete with file cleanup.
- **Sharing policy (people shares):** their anyone-with-the-link mode is
  view-only, editors must be linked accounts, legacy public-edit links
  are downgraded.
- **Public links** (`noteLinks.suite.js`, see
  `docs/modules/notes-sharing.md`):
  - Viewer and Editor links work with no account; viewers can't modify
    the note, its attachments or history;
  - only a SHA-256 hash of the token is stored, the URL is returned once,
    and ids or hashes don't work as tokens;
  - permission, attachment, expiry and revocation changes apply to the
    very next request, attachments included;
  - anonymous edits are recorded as "Shared-link editor" (`actorType:
    shared_link`, no account), in activity, versions and the note;
  - signed-in non-owners using a link stay anonymous, the owner stays
    themselves, registered editors keep their names;
  - editors can't change owner, category, colour, pin or sharing, or
    reach other notes and attachments;
  - stale revisions get 409, parallel saves have one winner;
  - tokens are redacted from logs; repeated invalid tokens -> 429;
  - anonymous edits record device details (owner-only) and a separate,
    30-day IP record; forwarding headers can't set the IP; registered
    edits record neither; details stay append-only.
- **Authorization:** other users get 404 on every note, attachment,
  activity and version route; there are no anonymous edits.
- **Audit records:** they can't be changed or bulk-deleted.
- **Atomicity:** on the replica set, a failed history write rolls back
  the note change.
- **Deletion:** shares and history are removed, and a minimal deletion
  record is kept.
- **Authentication:**
  - missing or invalid refresh cookie returns 401;
  - token rotation and replay detection;
  - grace period for refreshes from several tabs;
  - blocked or inactive accounts are refused.
- **Password reset:**
  - the same response for registered, unknown and disabled emails;
  - the link points at the frontend, and only a token hash is stored;
  - 15-minute expiry, single use (including two submissions at once);
  - a refused API key (logged without secrets, token cleared);
  - invalid input returns 400, never 500;
  - per-account cooldown and per-IP limits.
- **Limits:**
  - request body size, with a 413 response;
  - per-IP limit on verification-code requests;
  - code requests can't reveal who a note is shared with.

The per-IP rate-limit tests run last because they use up the limit for
the test process.
