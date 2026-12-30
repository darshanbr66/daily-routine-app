# Database schema

Models are in `server/src/models`; the fields are documented there. This page
lists what the Admin Portal and announcements added.

| Collection (model) | Holds |
|---|---|
| `AdminAuditLog` | What administrators did. Never updated or deleted: the model refuses it |
| `AdminLock` | `admins`: serialises role and status changes. A second document: one announcement run at a time |
| `EmailPreference` | One per user: consent with its time, source and wording version, unsubscribe token, addresses that bounced or complained |
| `Announcement` | Content, audience, status, and the finished email once scheduled |
| `AnnouncementDelivery` | One per announcement and user (unique): status, attempts, times |

`User` gained `statusReason` and `statusChangedAt` (not in normal reads) and two
indexes for the admin list. The old `refreshToken` fields are no longer read by
default. Nothing needs a migration: missing fields mean "no reason" and "no consent".
