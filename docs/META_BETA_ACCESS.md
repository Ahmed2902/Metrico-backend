# Meta beta access gate (AHM-141)

Temporary, until the tax ID, Meta Business Verification, Tech Provider verification and App Review are confirmed (AHM-140).

## Flow
1. The merchant (store Owner/Admin) enters their **Facebook ID** with consent: `POST /v1/stores/:storeId/integrations/meta/beta-access` with `{ "facebookId", "consent": true }`. Limited to 5 per hour per store and user. A numeric ID, a profile link or a username is accepted; only the ID or username is kept.
2. The request is saved as `PENDING` (one row per store) and an email is sent through Resend to the address in `RESEND_FROM` (the bare address is read out of `Name <address>`). It contains the Facebook ID, the store, the requester, the request ID and the SQL to accept or decline.
3. The owner adds the ID as a **Tester** in the Metrico app in Meta for Developers (App roles), then runs in the database:
   ```sql
   UPDATE "MetaBetaAccessRequest" SET "status" = 'ACCEPTED', "updatedAt" = now() WHERE "id" = '<request id>';
   ```
   Use `'DECLINED'` to decline. There is no operator API.
4. The merchant's Connections page now shows "accepted", how to accept Meta's tester invitation (Facebook → Settings → Apps and Websites → Requests → Accept), and the Connect Meta Ads button. Only an `ACCEPTED` request lets `POST .../integrations/meta/install` start OAuth; before that it returns `403 META_BETA_ACCESS_REQUIRED`.

Statuses: `PENDING`, `ACCEPTED`, `DECLINED`. A declined or pending merchant can submit again, which sets the row back to `PENDING` and sends a new email. An `ACCEPTED` request can only be changed in SQL.

## Why one table
The first version had a second table (`MetaBetaAccessAudit`) recording every status change and who made it, because it assumed several operators using an API. With one owner changing one column in SQL there is nobody to audit, so it was dropped.

## Configuration
- `RESEND_API_KEY` and `RESEND_FROM`: the owner email is sent from and to `RESEND_FROM`, so it must be a mailbox you read. There is no separate notification setting.
- Cutover is fail-closed. `self_serve` needs `META_ACCESS_MODE=self_serve` and `META_SELF_SERVE_APPROVAL_CONFIRMED=true`. Anything else is `manual_beta`.
- Stores that already have a Meta connection can still reconnect.

## Failure behaviour
The database write comes first. If the email cannot be sent (or Resend is not configured), the merchant still sees their request as pending and gets no error; the failure is logged as `META_BETA_NOTIFY_FAILED` with the request ID. Find unnoticed requests with:
```sql
SELECT "id", "storeId", "facebookId", "createdAt" FROM "MetaBetaAccessRequest" WHERE "status" = 'PENDING' ORDER BY "createdAt";
```
Submitting again re-sends the email.

## Privacy
The Facebook ID is stored in plain text so the owner can find it in the database. It is returned only to the merchant who entered it. No password, token or tax ID is collected, and no call to Meta is made: Meta's roles API does not support creating invitations.

## Migration
`20261204000000_meta_beta_access_single_table` drops the audit table and the old columns and adds `facebookId`. It deletes old requests that were not yet accepted, because their identifiers were encrypted and the owner can no longer act on them; accepted stores keep access. Apply it with `prisma migrate deploy`. It has not been applied to any database by this change.
