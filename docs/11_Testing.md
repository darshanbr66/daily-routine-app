# Testing

Tests use a temporary MongoDB in memory and a stand-in for Resend. They refuse
any other database and never send an email.

In `server/`:

| Command | Covers |
|---|---|
| `npm test` | Everything |
| `npm run test:admin` | Admin routes, roles, audit log, rate limits, change password |
| `npm run test:announcements` | Consent, content, sending job, webhook |
| `npm run test:savings`, `npm run test:split-...` | Those modules |

In `client/`: `npm run test:unit` (needs Node 21 or later), `npm run lint`,
`npm run build`. On Node 20, from Git Bash:
`node --test src/features/{split-settle,shares,auth,savings,admin}/lib/*.test.js`.

Suites can run side by side, but not too many: MongoDB must start within 10
seconds, and "Instance failed to start" means the computer was too busy.
