# Server integration tests

Runs the real Express app (routes, middleware, services, models) against
a throwaway in-memory MongoDB. No other service is needed.

```bash
cd server
npm test                  # both topologies, one after the other
npm run test:standalone   # standalone MongoDB: no transactions
npm run test:replset      # single-node replica set: transactions on (like Atlas)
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
| `mail.test.js` | Email transport: Brevo-style (STARTTLS) and Resend-style (implicit TLS) SMTP, auth failures, missing configuration |
| `passwordReset.test.js` | Forgot/reset password end to end, with the real mailer delivering to a local SMTP server |
| `helpers/isolation.js` | Test environment and database safety checks |
| `helpers/smtpServer.js` | Local SMTP server (authenticates, records messages, never relays) |

## Isolation

The tests can never reach production or a real mailbox:

- `MONGO_URI` is removed from the environment and `.env` is never loaded.
- The suite starts its own MongoDB on `127.0.0.1` and refuses any
  database address that isn't on this machine (`assertLocalDatabase`).
- JWT secrets are fixed test values.
- Email never leaves the machine: the collaboration suite replaces the
  mailer, and the email tests deliver to a local SMTP server on
  127.0.0.1 that records messages and never relays them.
- Each run gets a new, empty database, deleted afterwards.

## What it covers

- **Collaboration:** viewer/editor/owner roles, editor-only routes,
  activity for every action type, actor taken from the token.
- **Versions:** created on change only, compare, owner-only restore.
- **Concurrency:** stale `baseRevision` returns 409 `NOTE_CONFLICT`;
  parallel saves give one winner.
- **Attachments:** limit, replace, and delete with file cleanup.
- **Sharing policy:** public links are view-only, editors must be linked
  accounts, legacy public-edit links are downgraded.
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
  - SMTP failure (logged without secrets, token cleared);
  - invalid input returns 400, never 500;
  - per-account cooldown and per-IP limits.
- **Limits:**
  - request body size, with a 413 response;
  - per-IP limit on verification-code requests;
  - code requests can't reveal who a note is shared with.

The per-IP rate-limit tests run last because they use up the limit for
the test process.
