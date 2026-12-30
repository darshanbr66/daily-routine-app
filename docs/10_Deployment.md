# Deployment: Vercel client, VPS API (primary), Render API (backup)

## Topology

```
browser ──► https://<vercel domain>/api/*   (Vercel rewrite, client/vercel.json)
                │
                ├─► https://200.234.42.172.nip.io/api/*   VPS: nginx ─► Node   (primary)
                └─► https://daily-routine-app-i12a.onrender.com/api/*            (backup; switch by hand)
                         │
                         └─► MongoDB Atlas (shared)
```

The browser only ever talks to the Vercel domain. The refresh-token cookie
is therefore **first-party** (host-only on the Vercel domain) and is not
blocked by Safari/iOS (every iOS browser), Android in-app browsers or
"block third-party cookies" settings. Calling the API host directly from
the page (cross-site) made the cookie third-party, which these browsers
drop: users were signed out on every reload.

## Vercel (client project)

| Setting | Value |
|---|---|
| `VITE_API_URL` (Production env var) | `/api/v1` |
| `client/vercel.json` | `/api/:path*` rewrite to the active backend, **before** the SPA rewrite; `x-vercel-enable-rewrite-caching: 0` on `/api/*` so API responses are never CDN-cached |

The Vercel env var overrides `client/.env.production`. Changing an env var
needs a redeploy to take effect (Vite inlines it at build time).

Vercel limits for external rewrites: 120 s timeout (all plans). The request
body limit for external rewrites is not documented: verify a 10 MB
attachment upload on a preview deployment before going live.

**VPS nginx upload limit (measured 2026-12-18):** nginx rejects request
bodies over 1,048,576 bytes with an HTML 413 (default
`client_max_body_size 1m`), so attachments and receipts over ~1 MB fail on
the VPS today; the 413 has no CORS headers, so browsers report a network
error. Set `client_max_body_size 11m;` in the API server block, then
`sudo nginx -t && sudo systemctl reload nginx`. Render accepts at least
12 MiB at its edge; the app's own limits are 10 MiB per note attachment,
5 MiB per receipt, 100 KB JSON (640 KB for note writes).

## Backend environment (VPS and Render must match)

| Variable | Requirement |
|---|---|
| `NODE_ENV` | `production` (Secure cookie) |
| `MONGO_URI` | Same Atlas cluster **and** database on both |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Identical on both, or switching signs everyone out |
| `ACCESS_TOKEN_EXPIRE`, `REFRESH_TOKEN_EXPIRE` | Identical on both |
| `CLIENT_URL` | The canonical Vercel URL (used in email links and CORS) |
| `RESEND_API_KEY` | Resend API key (`re_...`); "sending access" is enough |
| `MAIL_FROM` | One plain address on a domain **verified in Resend**. Not a gmail.com address, and not `resend.dev`, which only delivers to the Resend account's own address |
| `MAIL_FROM_NAME` | Optional: the sender's name, e.g. `Daily Routine App` |
| `MAIL_REPLY_TO` | Optional: one address for replies |
| `TRUST_PROXY` | **Do not change yet.** Today the VPS resolves the real client IP for direct traffic and ignores forged `X-Forwarded-For`/`X-Real-IP` (verified 2026-12-18). Behind Vercel a hop count alone is not safe: if nginx appends (`$proxy_add_x_forwarded_for`), `2` finds the client but lets direct callers spoof; if nginx overwrites with `$remote_addr`, the client IP is lost whatever the value. Required first: a secret header added by Vercel and checked by the backend, so forwarded IPs are trusted only from Vercel (see residual risks) |
| `COOKIE_SAMESITE` | Unset (= `none`) until every user is on the proxied client; then `lax` |
| `ANNOUNCEMENTS_ENABLED` and the other announcement settings | Leave unset: announcements are then never sent. Setup: `docs/modules/announcements.md` |

All email goes through Resend's API (`server/src/config/mail.js`), over HTTPS.
`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE` and `EMAIL_PROVIDER`
are no longer read and can be deleted. `node scripts/check-mail.js` checks the
key and the sender without sending; `--send you@x.y` also sends a test email.

The sender's domain needs the DKIM and SPF records that Resend shows when the
domain is added (exactly as shown, not proxied); add DMARC after that.

Both deployments must run the same commit. Check without printing secrets:

```bash
# on each backend host, in the server directory
node -e "require('dotenv').config();const c=require('crypto');const f=v=>c.createHash('sha256').update(v||'').digest('hex').slice(0,12);console.log('access',f(process.env.JWT_ACCESS_SECRET),'refresh',f(process.env.JWT_REFRESH_SECRET),'db',new URL(process.env.MONGO_URI.replace('mongodb+srv','http')).host+new URL(process.env.MONGO_URI.replace('mongodb+srv','http')).pathname)"
git rev-parse --short HEAD
```

(On Render, compare the values in the dashboard instead.) The fingerprints
and the database host/name must be equal on both hosts.

### Checking which IP the rate limiter sees

Rate-limit responses carry `RateLimit-Policy: ...; pk=:<base64>:`. Decoded,
it is the first 12 hex characters of `sha256(<client IP the server used>)`:

```bash
curl -si https://<vercel domain>/api/v1/shares/public/invalid-probe | grep -i ratelimit-policy
echo '<base64 between the colons>' | base64 -d; echo
node -e "console.log(require('crypto').createHash('sha256').update(process.argv[1]).digest('hex').slice(0,12))" "$(curl -s https://api.ipify.org)"
```

Equal values: the server keys limits on your real IP. Different: `TRUST_PROXY`
is wrong for this path (too low = every user shares Vercel's IP; too high
= spoofable).

## Switching the backend (VPS ⇄ Render)

Manual, not automatic.

1. Confirm the target runs the same commit and the checks above match.
2. Wake the target if it is Render (open `/` and wait for the JSON).
3. Edit the `destination` of the `/api/:path*` rewrite in `client/vercel.json`.
4. Deploy the client (preview first, then production).
5. Re-run the IP check and one sign-in → reload → sign-out on a phone.

Sessions survive the switch only when both backends share the database and
JWT secrets: the cookie stays on the Vercel host and is sent to whichever
backend is behind the rewrite.

## Known residual risks

- Rate limits are counted per process and in memory; see
  `docs/04_Authentication.md` before running more than one backend process.
- Client IP behind the proxy is unresolved: do not switch
  `VITE_API_URL` to `/api/v1` until forwarded IPs are trusted only on
  requests carrying a secret header that Vercel adds (a `routes` entry
  with a `request.headers` transform; `routes` cannot be combined with
  `rewrites`/`headers`, so `vercel.json` must be converted) and that the
  backend checks with a timing-safe comparison. Without it, every user
  shares Vercel's IP for rate limits, or direct callers can spoof theirs.
- `server/test/authProxy.test.js` models an nginx that appends to
  `X-Forwarded-For`; confirm the real nginx config before relying on its
  rate-limit section.
- A refresh whose response is lost (network drop) after the server rotated
  the token leaves the browser with the old token; a retry within 30 s
  works, a later one is treated as replay and ends the session.
