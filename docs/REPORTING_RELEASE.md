# Native Meta release

Metrico uses its own Meta app for OAuth, account discovery, reporting and managed conversion setup. Each store authorizes its own Facebook profile and selected assets. Pilot users are manually invited to an app role, accept the invitation, then use Connect Meta. Invitations do not grant business-asset access or replace approval for a public launch.

The native reconciliation worker imports reporting into the existing store-scoped Meta tables. Dashboards read these facts. Shopify remains the commerce revenue source; margins, returns, availability, weekly briefs and A/B features remain intact. Storefront capture retains consented UTMs, click IDs, browser IDs, cart and checkout evidence.

Conversion workers enqueue and send native server-side events. New destinations start in preview (SHADOW). Previously disabled destinations stay disabled/paused until the owner explicitly resumes them. Consent, billing, source eligibility, dataset permissions and deduplication remain enforced. Synthetic tests require provider test codes; checkout tests require a Shopify development store and test orders.

Deployment: retain META_APP_ID, META_APP_SECRET, META_STATE_SECRET and the exact registered META_REDIRECT_URI. Set CONVERSION_DELIVERY_ENABLED=true in the deployed backend environment to run delivery; an explicit false remains the emergency stop. Request ads_read for reporting. The sharing permission upgrade requests ads_management for dataset discovery and event delivery using the merchant's own authorized connection. Shopify protected matching and TikTok Events API remain separately approval-gated.

The cleanup migration removes the retired authorization/report export tables, their triggers and functions. Applied historical migrations remain unchanged so existing and clean databases follow the same migration chain. No historical native reporting or Shopify tables are removed.

Before deploying the cleanup, stop the old scheduled Supabase export in its provider dashboard and revoke that destination's database credential so an outside job cannot recreate retired tables. Remove obsolete provider environment secrets from deployment configuration.

Validate after merge: connect an invited profile, select its ad account, refresh reports, select its dataset, review preview/live ownership controls, then use Connections → Testing with an Events Manager test code. Verify the test receipt and Events Manager independently; test acceptance is not proof of attribution or real purchase delivery. Never enable duplicate browser/server tracking without confirming ownership and matching event IDs.
