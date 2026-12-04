# Meta Tester operating runbook (AHM-173)

Status: **DRAFT, not yet confirmed by Ahmed.** Steps marked `CHECK WITH AHMED` need a real look at the Meta for Developers dashboard, or a decision, before this runbook is relied on. Nothing in the repo can verify them.

Applies until Meta approves the app (tax ID, Business Verification, Tech Provider verification and App Review; tracked in AHM-140). Until then every Meta merchant is added as a **Tester** by hand. The mechanism is described in [META_BETA_ACCESS.md](META_BETA_ACCESS.md); this runbook is the operating procedure on top of it.

Never paste secrets (API keys, tokens, passwords, tax ID documents) into this file, into tickets, or into messages to merchants. Metrico never asks a merchant for them.

## Approval status

| Item | Status |
| --- | --- |
| Tax ID | `CHECK WITH AHMED`: Ahmed to fill in (status and date). |
| Meta Business Verification | `CHECK WITH AHMED`: Ahmed to fill in. |
| Tech Provider verification | `CHECK WITH AHMED`: Ahmed to fill in. |
| App Review (production access) | `CHECK WITH AHMED`: Ahmed to fill in. |

## 1. Where Tester requests appear

A request is created when a merchant (store Owner or Admin) submits their Facebook ID on the Meta connection screen (`POST /v1/stores/:storeId/integrations/meta/beta-access`).

1. **Email.** An email with subject `Meta beta access requested: <store domain>` is sent to the address in `RESEND_FROM` (the bare address is read from `Name <address>`). It contains the Facebook ID, the store, the requester's email, the request ID, and the accept/decline SQL. If the merchant switched to another Facebook account, it also has a `Switching from: <old ID>` line.
2. **Database.** The request is one row per store in `MetaBetaAccessRequest`, status `PENDING`. The database write happens first, so a row exists even if the email fails.
3. **Daily sweep.** If the email fails (or Resend is not configured), the merchant sees no error and the failure is logged as `META_BETA_NOTIFY_FAILED` with the request ID. Check the queue at least once per working day:

   ```sql
   SELECT "id", "storeId", "facebookId", "createdAt" FROM "MetaBetaAccessRequest" WHERE "status" = 'PENDING' ORDER BY "createdAt";
   ```

   (Query is the one in META_BETA_ACCESS.md.) A merchant submitting again re-sends the email.

Prerequisite: `RESEND_API_KEY` and `RESEND_FROM` are set, and `RESEND_FROM` is a mailbox that is actually read.

## 2. Response-time target

**Proposed target: act on every `PENDING` request within 1 business day of the email.** `CHECK WITH AHMED`: this number is a proposal, not taken from the repo. Confirm or change it.

The merchant is told "this can take some time" (see section 5), so no time promise is made in the product itself. If the target will be missed (travel, holiday), tell the merchant by email.

## 3. Add the merchant as a Tester

1. Open the request email (or the SQL row) and copy the **Facebook ID** exactly. The merchant may have entered a numeric ID, a profile link or a username; only the numeric ID or the username is stored.
2. In **Meta for Developers**, open the Metrico app, then **App roles > Roles > Add People** (this is the path in the request email).
3. Choose **Tester** and enter the Facebook ID. **Do not use Admin or Developer.**
4. `CHECK WITH AHMED`: confirm on the real dashboard that these menu names and the Tester option match, whether a username (not a numeric ID) is accepted in the Add People field, and what Meta shows when the ID is wrong or the person cannot be found.
5. Do not attempt to automate this. Metrico makes no call to Meta, and Meta's roles API does not support creating invitations.

The merchant must still accept Meta's tester invitation themselves (Facebook > Settings > Apps and Websites > Requests > Accept). `CHECK WITH AHMED`: confirm that path is current.

## 4. Mark the request accepted

Only after step 3 is done, run in the database (replace the ID with the `Request ID` from the email):

```sql
UPDATE "MetaBetaAccessRequest" SET "status" = 'ACCEPTED', "updatedAt" = now() WHERE "id" = '<request id>';
```

To decline instead (for example the ID is wrong or it is not a real merchant), use the same statement with `'DECLINED'`. There is no operator API. Statuses are `PENDING`, `ACCEPTED`, `DECLINED`.

Then verify: re-run the `PENDING` query above and confirm the row is gone from it, and tell the merchant (section 5).

Notes from the code:
- The status is **guidance only**. Connect Meta is never blocked by Metrico: Owners and Admins can always start OAuth, and Meta itself shows its own error page to an account that is not a Tester.
- The Facebook ID form stays available after `ACCEPTED`. If the merchant submits a different ID, the row goes back to `PENDING` and you get a new email with `Switching from: <old ID>`. Add the new ID as a Tester, then accept again. See section 6 for the old ID.

## 5. What to tell the merchant

The product shows these messages for each status; keep your own messages consistent with them.

| Status | Shown in the product |
| --- | --- |
| `PENDING` | "Your request was sent. We add you in Meta by hand, so this can take some time. Reload this page later to check." |
| `ACCEPTED` | "Your request is accepted. Accept Meta's tester invitation first, then connect Meta Ads." |
| `DECLINED` | "We could not approve this request. Check your Facebook ID and send it again, or contact support." |

The merchant's Connections page shows "accepted" and how to accept the invitation. When you accept a request, also email the merchant (suggested text):

> Hi, you are now added as a Tester for Metrico in Meta. Please accept Meta's invitation first: Facebook > Settings > Apps and Websites > Requests > Accept. Then open Metrico > Connections and choose Connect Meta Ads. If you see an error from Meta, reply here with a screenshot.

When declining, say the ID could not be used and ask them to check it and submit again. Never ask for a password, token or tax ID.

## 6. Remove Testers

The repo has no removal code, and Metrico does not call Meta, so removal is manual in Meta. `CHECK WITH AHMED`: all dashboard steps below need a real check.

Remove a Tester when: the merchant asks, the merchant switched to a different Facebook account (old ID), the store is deleted or churns, or a request was added by mistake.

1. In Meta for Developers, open the Metrico app > **App roles > Roles**, find the person (by Facebook ID / name), and remove them. `CHECK WITH AHMED`: exact menu and wording.
2. `CHECK WITH AHMED`: confirm whether removing a Tester also invalidates an ad account connection already made through Metrico, or whether the merchant must also disconnect Meta in Metrico (and what the Metrico disconnect action is called).
3. Database: the repo defines no "removed" status. If the row should no longer count as accepted, set it to `DECLINED` with the same `UPDATE` as in section 4. `CHECK WITH AHMED`: confirm that is the preferred convention.
4. Switching accounts: when a merchant replaces their Facebook ID, only the new ID is stored; the old one is in the `Switching from:` line of the email. Remove the old ID in Meta once the new one is added.
5. Cap: `CHECK WITH AHMED`: Meta may limit the number of Testers per app; check the dashboard and record the limit here.

## 7. Switch to self-serve after Meta approval

Do this only after tax ID, Business Verification, Tech Provider verification and App Review are all confirmed (AHM-140). The cutover is fail-closed and takes **both** values, as in [META_BETA_ACCESS.md](META_BETA_ACCESS.md): `self_serve` needs `META_ACCESS_MODE=self_serve` and `META_SELF_SERVE_APPROVAL_CONFIRMED=true`. Anything else, including a typo, a missing value, or only one of the two, is `manual_beta`. Values are compared after trimming whitespace and must be exactly `self_serve` and `true`.

1. Confirm approval in the table at the top of this file (`CHECK WITH AHMED`: Ahmed fills it in and confirms App Review gives production access to the Metrico app).
2. Set both variables in the production environment:
   ```
   META_ACCESS_MODE=self_serve
   META_SELF_SERVE_APPROVAL_CONFIRMED=true
   ```
   The defaults in `.env.example` are `manual_beta` and `false`. The variables are read from the environment at startup, so restart/redeploy the service after changing them.
3. Verify: the merchant view (`GET /v1/stores/:storeId/integrations/meta/beta-access`) returns `mode: "self_serve"`. In this mode, new submissions return `409 META_BETA_CLOSED` ("Meta Ads access requests are closed.").
4. Merchants who were added as Testers need no change. Decide what to do with the existing Testers in Meta once production access is live: `CHECK WITH AHMED` (leave them, or clean up).
5. Rollback: set `META_ACCESS_MODE=manual_beta` (or `META_SELF_SERVE_APPROVAL_CONFIRMED=false`) and redeploy. Submissions re-open and this runbook applies again.
6. When the cutover is stable, mark this runbook as retired.

## Quick reference

| Task | Where |
| --- | --- |
| New request | Email to `RESEND_FROM`, or `SELECT ... WHERE "status" = 'PENDING'` |
| Add Tester | Meta for Developers > Metrico app > App roles > Roles > Add People > Tester |
| Accept / decline | `UPDATE "MetaBetaAccessRequest" SET "status" = 'ACCEPTED' / 'DECLINED' ...` |
| Email failed | Log `META_BETA_NOTIFY_FAILED` + the `PENDING` query |
| Cutover | `META_ACCESS_MODE=self_serve` and `META_SELF_SERVE_APPROVAL_CONFIRMED=true` |

Code: `src/modules/meta-beta-access/` (policy, service, email, routes); env parsing in `src/config/env.ts`.
