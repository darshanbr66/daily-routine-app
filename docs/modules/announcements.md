# Announcements

Product updates by email, written in the Admin Portal. **Sending is off until it
is set up as below.** Writing and previewing always work.

## Who gets them

Only users who are active, have a confirmed email address, turned on "Email me
product updates" in Settings, and whose address hasn't bounced or complained.
Consent is off by default and nothing turns it on except the user. All of this
is checked when sending starts and again just before each email.

Every email has an unsubscribe link and the one-click headers mail apps use.
The link opens a page with a button, because mail scanners open links too.

If the text next to the checkbox changes in meaning, change `CONSENT_VERSION` in
`emailPreference.service.js` too: it records what each person agreed to.

## Turning it on

In this order, on the server that sends:

1. Add a domain you own in Resend and wait until it is **verified**. Set
   `MAIL_FROM` to an address on it.
2. In Resend, add a webhook to `https://<api address>/api/v1/webhooks/resend` for
   `email.sent`, `email.delivered`, `email.bounced`, `email.complained`,
   `email.failed` and `email.suppressed`. Put its secret in `RESEND_WEBHOOK_SECRET`.
3. Set the rest, still without `ANNOUNCEMENTS_ENABLED`, and restart the API.
4. Try the job: `node scripts/announcements.js --dry-run`. It writes and sends nothing.
5. Add it to the crontab of the user that runs the API:

   ```cron
   */5 * * * * cd /path/to/server && /path/to/node scripts/announcements.js >> /path/to/logs/announcements.log 2>&1
   ```

6. Set `ANNOUNCEMENTS_ENABLED=true`, restart the API, send yourself a test, then
   send a first announcement to a few selected people.

| Variable | Meaning |
|---|---|
| `ANNOUNCEMENTS_ENABLED` | Only `true` allows sending |
| `ANNOUNCEMENT_SENDER_DOMAIN` | The approved domain; must be the domain of `MAIL_FROM`. `resend.dev` is refused |
| `ANNOUNCEMENT_HOURLY_LIMIT` | Default 20 |
| `ANNOUNCEMENT_DAILY_LIMIT` | Default 50 per UTC day |
| `RESEND_WEBHOOK_SECRET` | `whsec_...`; without it webhooks answer 503 |

The API and the job both check the first two. The app can't ask Resend whether a
domain is verified (a sending-only key isn't allowed to), so set the domain only
once Resend shows it as verified.

The limits leave room for password resets and savings reminders: Resend's free
plan has 100 emails a day and 3,000 a month for everything together. At 50 a
day, 500 people take 10 days.

## Stopping

**Pause** or **Cancel** in the Admin Portal stops the current run before its
next email. `ANNOUNCEMENTS_ENABLED=false` stops the job from its next run on.

## Steps

`draft → scheduled → sending → completed`, with `paused` and `cancelled` on the
way. A scheduled one can go back to draft. The email is fixed when it is
scheduled. The job pauses an announcement by itself when Resend refuses the key
or the sender, or five emails in a row, and shows why.

## Deliveries

| Status | Meaning |
|---|---|
| `pending` | Waiting for its turn |
| `sending` | On its way |
| `retry` | Not sent; tried again later, 5 attempts in all |
| `sent` | Accepted by Resend |
| `failed`, `bounced` | Refused, or returned by the recipient's server |
| `unknown` | May have been sent, the answer was lost. Not sent again |
| `skipped` | No longer allowed to get it when its turn came |
| `cancelled` | The announcement was cancelled first |

Nobody gets an announcement twice: there is one delivery per user, only one run
works at a time, and each email carries its delivery's id as Resend's
idempotency key (valid 24 hours, so nothing is retried after 23).

A permanent bounce or a spam complaint stops all later announcements to that
address. Password resets and other emails aren't affected.

## Images

JPEG, PNG or WebP up to 900 KB (nginx refuses uploads over 1 MB). They are
re-encoded to at most 1200 pixels wide, without metadata, and can be opened by
anyone who has the link, as email needs. Unused ones are deleted after 7 days.
