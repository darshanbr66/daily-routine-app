# Split & Settle — Deployment (receipt image processing)

This guide covers what Split & Settle needs on the server (VPS). Phase 3 adds one native dependency, `sharp` (libvips), used to decode and re-encode receipt images (ADR-021, security §6.5).

## 1. Platform requirements
- **Node.js ≥ 20.9.0.** This is sharp's engine requirement; development uses Node 20.20.
- **OS / CPU with prebuilt binaries:** Linux x64 or arm64 (glibc, or musl such as Alpine), macOS x64/arm64, Windows x64/arm64. No compiler, Python or system libvips is needed; the binaries come from npm as `@img/sharp-*` packages.
- **Other platforms** (e.g. 32-bit ARM, FreeBSD) fall back to a WebAssembly build. It is much slower; avoid it in production.
- **Disk:** about 30–40 MB more in `server/node_modules`.
- **Network at install time:** the binaries are ordinary npm packages from the npm registry. No extra download host is involved.

## 2. Installing dependencies on the VPS (`npm ci`)
Always install **on the VPS itself**, from the committed lockfile:

```bash
cd /path/to/daily-routine-app/server
node -v                      # must be >= 20.9.0
npm ci --omit=dev            # exact versions from package-lock.json; production deps only
node -e "const s=require('sharp'); console.log('sharp', s.versions.sharp, 'libvips', s.versions.vips)"
```

- Use `npm ci`, not `npm install`. It installs exactly what `package-lock.json` records and fails if `package.json` and the lockfile disagree.
- **Never copy `node_modules`** from a developer machine, especially Windows/macOS → Linux, or x64 → arm64. The native binary would be for the wrong platform, and `require("sharp")` fails at start-up with "Could not load the sharp module".
- **Do not omit optional dependencies** (`--omit=optional` / `--no-optional`). The platform binaries are optional dependencies; without them sharp cannot load.
- **Docker:** run `npm ci` inside the image, for the image's platform. With `--platform`/buildx, build per target architecture. Alpine images get the `linuxmusl` binaries automatically.
- **Verify:** the last command above must print the versions. If it throws, the app's receipt routes will fail to load; fix the install before restarting.
- **After upgrading Node to a new major version:** run `npm ci` again.

## 3. Memory and concurrency settings
Each app process limits how many images it decodes at once:

```
slots per process = clamp( floor( (memory / 4) / processes / 320 MB ), 1, CPU count )
```

| Variable | Default | Meaning |
|---|---|---|
| `SPLIT_RECEIPT_MEMORY_MB` | `os.totalmem()` | Memory available to the app, in MB. **Set it in containers**: `os.totalmem()` reports the host's memory, not the container limit. |
| `SPLIT_APP_PROCESSES` | `1` | Number of app processes sharing that memory, e.g. PM2 `instances` or cluster workers. |
| `SPLIT_RECEIPT_DECODE_CONCURRENCY` | derived | Explicit slots per process; overrides the formula. |
| `SPLIT_RECEIPT_DECODE_QUEUE` | `8` | Uploads that may wait per process; beyond that the API answers `503 TRY_AGAIN`. |

Examples: 1 GB VPS with 1 process → 1 slot. 2 GB with 2 PM2 instances → 1 slot each. 4 GB with 1 process → 3 slots, at most one per CPU.

**glibc memory fragmentation.** On glibc Linux, set `MALLOC_ARENA_MAX=2` in the process environment (PM2 `env`, systemd `Environment=`). It keeps resident memory from growing after many decodes. This is a common mitigation for native image processing on glibc; it isn't needed on Alpine/musl.

Peak memory is about 320 MB per active slot plus the normal app footprint. Uploads are capped at 5 MB and handled in memory, so the bounded queue also bounds buffered uploads (8 × 5 MB per process).

## 4. Feature flags: receipt uploads stay OFF unless you turn them on
| Flag | Where | Default | Effect |
|---|---|---|---|
| `SPLIT_SETTLE_ENABLED` | server env | off | Whole `/api/v1/split` API. |
| `VITE_SPLIT_SETTLE_ENABLED` | client build env | off | Navigation and pages. |
| `SPLIT_RECEIPT_UPLOADS_ENABLED` | server env | **off** | Receipt uploads (`403 RECEIPT_UPLOADS_DISABLED` when off). |
| `VITE_SPLIT_RECEIPT_UPLOADS_ENABLED` | client build env | **off** | Shows the upload button. |
| `SPLIT_RECONCILE_WORKER_ENABLED` | server env | **off** | Scheduled reconciliation worker (Step 4.5). See §7 before enabling. |
| `SPLIT_OUTBOX_WORKER_ENABLED` | server env | **off** | Outbox worker (Phase 6.1): in-app notifications, reminders, opt-in emails, invite emails, receipt cleanup. See §9 before enabling. |

None of these is set in the committed `.env` files, and nothing enables them automatically. To enable receipt uploads in production:
1. Complete §2 and §3.
2. Set the server flag and restart.
3. Rebuild the client with the client flag.

Viewing and removing existing receipts work regardless of the upload flags.

## 5. Keeping sharp/libvips patched
- libvips parses untrusted images, so its security fixes matter. They arrive as new `sharp` releases.
- Check `npm outdated sharp` and the sharp release notes regularly (at least monthly) and before enabling uploads.
- Upgrade in development, then run `npm test` (the receipt decoder suite covers corrupt data, bombs, metadata and concurrency), commit the lockfile, and deploy with `npm ci`.

## 6. Operations
- **Pending-file cleanup:** `node scripts/split-receipt-cleanup.js` removes abandoned pending uploads. Uploads also clean up in bounded batches. Decoding happens before any file is stored, so decode failures never create pending files.
- **Logs:** unexpected decoder errors are logged as `[split] receipt pipeline error: …`. Ordinary unreadable images are refused quietly with a 422.

## 7. Reconciliation worker (Step 4.5): OFF until verified
The worker reconciles every due group every 5 minutes (± 30 s jitter). A group is due when it was never reconciled, its ledger has moved past the last clean run, or the last clean run is older than 24 hours. Each group run takes a lease in `split_job_leases` (database clock, 120 s, renewed every 30 s). Every write of a run is fenced by that lease. Clean runs set `lastReconciled` and create checkpoints every 500 entries. Failed runs lock the group (financial rules §11).

It starts only when **all** of the following hold. Otherwise the process logs `[split] RECONCILE_WORKER_DISABLED reason=…` and never starts it:
1. `SPLIT_SETTLE_ENABLED=true` and `SPLIT_RECONCILE_WORKER_ENABLED=true`.
2. The production snapshot probe passes at start-up. Check it first by hand against the real deployment: `node scripts/split-reconcile.js --probe`. It must report snapshot reads supported (a replica set or Atlas cluster with WiredTiger, and `snapshot` read concern within the 300 s window).

Until the worker runs, no checkpoint exists, so the write-path check C sums every member posting from sequence 1. This is correct, but it costs about 90 ms per expense write at 5,000 entries on a developer laptop (`npm run test:split-scale`). Enabling the worker after the probe passes brings this back to the flat ~10 ms measured in the phase-4 plan §5.

Run-time logs: `RECONCILE_LEASE_LOST`, `RECONCILE_RUN_ERROR`, `RECONCILE_TICK_ERROR` (operational), and the lock and failure logs described in financial rules §11.

## 8. Recovery tooling (Step 4.6): production recovery is DISABLED
Recovery lives only in `scripts/split-recovery/cli.js`. There is no HTTP route, and the application `admin` role has no part in it. In production (`SPLIT_ENV=production`, or any database host that is not local), every command except `lock` refuses with `TRUST_ANCHOR_EMPTY`. The reason is that `scripts/split-recovery/trust.js` ships with an **empty** custodian key. The read-only `scripts/split-reconcile.js` (reconcile, `--probe`) works regardless.

Enabling production recovery needs all of these first (phase-4 plan §8.1–8.2):
1. Three different people hold the operator, reviewer and key-custodian roles, each with their own Ed25519 key generated offline (`cli.js keygen`).
2. The custodian signs a registry naming the operators and reviewers (`cli.js registry-sign`). Each reviewer attests their app accounts and that they have no other accounts.
3. The custodian's public key and key id are committed to `trust.js` through a reviewed change.

The procedure is plan, submit, review, then execute (§8.4). Each step is one transaction, and the group stays locked unless the post-correction reconciliation equals the approved outcome. `cli.js verify --incident INC-…` re-checks the stored records later. Locally (`SPLIT_ENV` ≠ production and a local database) no approvals are needed, which is how the test suite exercises it.

## 9. Outbox worker (Phase 6.1): OFF until verified
Side effects (notifications, 3/7/30-day settlement reminders, opt-in emails, invite emails, hourly pending-receipt cleanup) are written to `split_outbox` **inside** the transaction of the change that causes them. Nothing is sent until the worker runs. While it is off, records accumulate as `pending` and are processed in order once it starts (reminders whose settlement is no longer pending are skipped).

The worker starts from `server.js` only when **both** `SPLIT_SETTLE_ENABLED=true` and `SPLIT_OUTBOX_WORKER_ENABLED=true`, and transactions are available. It runs on every instance; records are claimed one at a time with a 60 s lease on the database clock; handlers are idempotent; 8 failed attempts → `failed` (kept, logged as `[split] OUTBOX_FAILED`, no personal data).

Before enabling it in production:
1. `CLIENT_URL` must be set (links in emails). Without it email jobs fail and are retried, then marked `failed`.
2. The existing SMTP settings used by password reset must work (`config/mail.js`; nothing new is added). Send one test reset email first.
3. Decide whether reminders should go out for settlements recorded while the worker was off (they will, once, if still pending).
4. Enable on one instance first and watch for `OUTBOX_FAILED`.

Emails never contain amounts. Settlement emails go only to users who opted in (Settings → Split & Settle), checked at send time. Invite emails go only on an explicit member action (1 per 24 h, 3 per placeholder). The invite token rides in the outbox record until the email is sent and is then removed from it.

## 10. Phase 5–7 deployment notes
- New collections (created on first use; indexes by Mongoose `autoIndex` or `Model.init()`): `split_settlements`, `split_settlement_transitions`, `split_outbox`, `split_notifications` (TTL 180 days), `split_user_preferences`. `split_expenses` gains `scope: "personal"` documents and a partial index `{ owner, status, expenseDate, _id }`.
- Reconciliation reports are now **version 2** (they include settlements). Version-1 reports stored earlier remain valid history; recovery packets built by an older script version must be rebuilt.
- No new dependencies, no `.env` changes, no migrations.
