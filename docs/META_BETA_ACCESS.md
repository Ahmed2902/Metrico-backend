# Meta beta access gate (AHM-141)

Temporary, until the tax ID, Meta Business Verification, Tech Provider verification and App Review are confirmed (AHM-140).

## Flow
1. Merchant (store Owner/Admin) submits one Facebook account email or numeric Facebook User ID with consent: `POST /v1/stores/:storeId/integrations/meta/beta-access`. Limited to 5 per hour per store and user.
2. A Metrico operator reads the queue at `GET /v1/operator/meta-beta-access`, adds the person as a **Tester** in Meta for Developers → App Roles by hand, then sets `INVITATION_SENT`.
3. After checking the Meta App Dashboard the operator sets `ACCEPTED`: `PATCH /v1/operator/meta-beta-access/:requestId` with `{ "status": "ACCEPTED" }`.
4. Only then does `POST .../integrations/meta/install` start the existing OAuth flow. Before that it returns `403 META_BETA_ACCESS_REQUIRED`.

States: `PENDING`, `INVITATION_SENT`, `ACCEPTED`, `DECLINED_BLOCKED`, `WITHDRAWN`, `EXPIRED`. Terminal states are final. The merchant can withdraw before acceptance.

## Decisions to review
- **Operator authorization did not exist.** Operators are the user IDs in `PLATFORM_OPERATOR_USER_IDS`. Empty means nobody; non-operators get a 404. Store roles never grant it. Replace this with a real platform-admin model when one exists.
- **Cutover is fail-closed.** `self_serve` needs `META_ACCESS_MODE=self_serve` and `META_SELF_SERVE_APPROVAL_CONFIRMED=true`. Anything else is `manual_beta`.
- **Existing Meta connections are untouched.** A store that already has a connection can still reconnect.

## Privacy
The identifier is encrypted at rest, returned only to operators, and cleared when the request is accepted or ends. The audit trail holds statuses and actors only, never the identifier or the operator's reason. No password, token or tax ID is collected. No call to Meta is made: Meta's roles API does not support creating invitations.

The migration `20261203000000_meta_beta_access` is a file only and is not applied to any database.
