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
