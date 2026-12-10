# First merchants: pilot runbook

For the first 5 merchants. It lists what must be true before the first install, what to check every day, and what to do when something is wrong. Facts here come from the code and the Azure docs; anything that needs a live account says **Owner**.

## 1. Before the first merchant installs (Owner)

| Step | Why | Where |
| --- | --- | --- |
| Set the two Shopify plans to 34.99 and 49.99 USD | The backend checks plan prices exactly and refuses a subscription that does not match | Partner Dashboard, `docs/BILLING_PLANS.md` |
| Add the `app_subscriptions/update` webhook topic | Plan changes and cancellations reach the store at once instead of waiting for reconciliation | Partner Dashboard |
| Set `SENTRY_DSN` (backend) and `NEXT_PUBLIC_SENTRY_DSN` (frontend variable) | Errors are only reported in production when a DSN is set (`src/lib/monitoring.ts`) | Azure app settings, GitHub variable |
| Set `OPERATOR_ALERT_EMAIL`, `RESEND_API_KEY`, `RESEND_FROM` | Sync alerts email the store's Owners and Admins, and the operator address, when a connection needs reauthorisation, goes stale, pauses on budget or fails to import | Azure app settings |
| Set `NEXT_PUBLIC_SUPPORT_EMAIL` to a mailbox you read | Merchants need a way to reach you from the app | GitHub variable |
| Run one full install on a development store: accept billing, first sync, Home, Money, uninstall, reinstall | Nobody has done this end to end on production | Production |
| Check the first-production smoke list in `docs/AZURE_CONTAINER_APPS.md` | Health, OAuth, sync, webhook delivery, pixel `lastEventAt`, worker alive | Production |

The backend refuses to start in production with localhost URLs, and every deploy waits for `/health/ready` on the new revision, so a bad URL setting fails the deploy instead of reaching merchants.

## 2. Pick the 5 merchants

Ideally: one with Bosta, one mostly cash on delivery, one running Meta or TikTok ads, one on Shopify Payments, one small. Tell each of them: read-only access, early version, you will compare numbers with theirs, and ad decisions are advice only.

Do not promise: live Bosta or other couriers (not tested on real data), Google Ads (Beta, never run on a real account), payment-gateway fees (estimated outside Shopify Payments), customer cohorts (need protected customer data approval, `docs/CUSTOMERS.md`).

## 3. First hour after each install

1. Open the store's sync health (`GET /v1/stores/:storeId/sync-health`, or the Data quality screen): Shopify and each ad channel should reach a first sync. A connection that has never synced is still starting, not failed.
2. Check the first sync finished and orders, products and costs are present.
3. Ask the merchant to enter product costs if Shopify has none: without them margin and break-even are Unknown by design, and the top recommendation will be FILL_COSTS.
4. Confirm the pixel is installed and `lastEventAt` advances.

## 4. Compare the numbers by hand (first week, each merchant)

Use the same dates and the store's timezone. Differences are expected only where noted.

| Metrico | Compare with | Expected |
| --- | --- | --- |
| Money net revenue | Shopify Analytics sales less returns, same dates | Equal; a difference is a bug, report it |
| Orders counted | Shopify orders (excluding test and cancelled) | Equal |
| Ad spend per channel | Meta, TikTok or Google Ads Manager, same dates and account currency | Equal when the account currency equals the store currency; other currencies are left out, not converted |
| Products net revenue | Money net revenue | Equal for the same period |
| Product margin | Merchant's own cost sheet | Revenue minus product cost before ads, fees and return loss; Unknown if any cost is missing |
| Delivered revenue | Courier report | Assumed until a courier is connected; Metrico never marks it confirmed without one |

A number that is wrong, or a 0 where it should say Unknown, is the highest-priority bug in the pilot. Write down the store, the screen, the dates and both numbers.

## 5. Every day for the first week

- Sentry: new errors since yesterday, any on the worker.
- Operator alert emails: reauthorisation required, stale (no sync for 48 hours), budget paused, import failed.
- Sync health for each pilot store.
- Event delivery per ad platform: purchase events failing is a finding on the merchant's Home.
- GitHub Actions: no failed deploy. A merge to main deploys to production automatically, so during the pilot merge only reviewed changes, and outside the merchants' working hours where possible.

## 6. When something is wrong

| Symptom | First step |
| --- | --- |
| A deploy failed | The old revision keeps serving. Read the failed job, fix, and run again. The frontend can be re-run by dispatching `container-images.yml` or re-running failed jobs. No database rollback is attempted. |
| A bad release reached merchants | Pause auto-deploy by setting the repository variable `AZURE_AUTO_DEPLOY_ENABLED` to `false`, then activate the previous revision in Azure under Revisions and replicas. A migration that already ran is not undone: keep migrations compatible with the previous release (`docs/AZURE_AUTO_DEPLOY.md`). |
| A connection needs reauthorisation | The merchant reconnects the channel. The alert email says which. |
| A number looks wrong | Section 4. Do not edit data; report it with the two numbers. |
| A merchant wants to leave | Uninstalling the app erases their data, marks the plan cancelled and revokes AI refresh tokens; the exact retention table is in `docs/AUDIT_AND_RETENTION.md`. |

## 7. What is not covered yet

Live Bosta (AHM-204), payment-gateway fees (AHM-269), session device, customer cohorts, Google Ads on a real account (AHM-172), and a green full browser run (CI runs 13 specs; the full suite has older failures being diffed). See `docs/LAUNCH_CHECKLIST.md`.
