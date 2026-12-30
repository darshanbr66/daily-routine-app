# Authentication

- **Access token:** a short-lived JWT in the `Authorization` header. The
  account is looked up on every request, so a blocked, inactive or deleted
  account loses access at once, also with a token issued earlier. The role
  comes from the database too, not from the token.
- **Refresh token:** an httpOnly cookie, stored as a hash in `UserSession` and
  replaced on every refresh. Blocking or changing a role ends all sessions.
- **Signing a device out** in the Admin Portal ends its session. An access
  token it already has works until it expires (`ACCESS_TOKEN_EXPIRE`).
- **Shared notes** opened by email code use a separate guest token that belongs
  to the share, not to an account. Blocking an account doesn't affect it.

## Registration and passwords

The server checks the name, the email address and a password of at least 8
characters. Changing a password needs the current one; a wrong one answers 400.

## Rate limits

| What | Limit |
|---|---|
| Failed sign-ins for one account | 10 in 15 minutes |
| Sign-ins from one IP | 300 in 15 minutes |
| Registrations from one IP | 100 an hour |
| Refreshes of one session | 30 a minute |
| Changes by one administrator | 60 a minute |
| Test emails by one administrator | 10 an hour |
| Confirmation codes for one user | 1 a minute, 5 an hour (kept in the database) |

After too many failures an account can't sign in for the rest of the 15
minutes, even with the right password. People already signed in aren't affected.

### Limits are counted in memory

Except for confirmation codes, counts live in the memory of one Node process.
There is no Redis, by decision. This means:

- **Several servers or processes count separately.** With N of them behind a
  load balancer (or PM2 in cluster mode) someone can get up to N times each
  limit. Switching from the VPS to Render starts at zero.
- **A restart or deployment clears the counts.**
- Today one process serves all traffic, so the limits hold as written. Before
  running more than one, move the counts to a shared store (`express-rate-limit`
  accepts one) or limit at nginx.
- **IP limits are loose on purpose:** behind Vercel many people may appear to
  have one address (`TRUST_PROXY` in [10_Deployment.md](10_Deployment.md)). The
  account limit is what stops password guessing.

The number of announcement emails per hour and day is counted in the database
and holds for any number of servers.
