# Server integration tests

Runs the real Express app (routes, middleware, services, models) against
a throwaway in-memory MongoDB. No other service is needed.

```bash
cd server
npm test                  # both topologies, one after the other
npm run test:standalone   # standalone MongoDB: no transactions
npm run test:replset      # single-node replica set: transactions on (like Atlas)
```

The first run downloads a MongoDB binary (~100 MB, cached in
`node_modules/.cache/mongodb-memory-server`). Each topology takes about
a minute.

## Files

| File | Purpose |
|---|---|
| `standalone.test.js`, `replset.test.js` | Entry points: pick the topology, then run the suite |
| `collab.suite.js` | The tests (notes, sharing, activity, versions, concurrency, auth) |
| `helpers/isolation.js` | Test environment and database safety checks |

## Isolation

The tests can never reach production or a real mailbox:

- `MONGO_URI` is removed from the environment and `.env` is never loaded.
- The suite starts its own MongoDB on `127.0.0.1` and refuses any
  database address that isn't on this machine (`assertLocalDatabase`).
- JWT secrets are fixed test values.
- The mailer is replaced; emails are captured in memory.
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
- **Limits:**
  - request body size, with a 413 response;
  - per-IP limit on verification-code requests;
  - code requests can't reveal who a note is shared with.

The per-IP rate-limit tests run last because they use up the limit for
the test process.
