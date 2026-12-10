# Shopify App Pricing launch contract

Metrico uses **Shopify App Pricing** for public App Store billing. Do not add Stripe, Lemon Squeezy, `appSubscriptionCreate`, or a second recurring billing authority for the Shopify-distributed product.

## Launch plans

Ahmed set these prices and 14 trial days on both plans on 2026-12-10 (Africa/Cairo). Source catalogs already match. Actual hosted plans remain an account task; use [account setup](SHOPIFY_APP_ACCOUNT_SETUP.md) for exact value/environment mappings. Shopify determines returning-store trial eligibility.

Configure these as public monthly plans in Shopify's Partner/Dev Dashboard:

| Plan | Price | Billing | Trial |
| --- | ---: | --- | --- |
| Essentials | **$34.99 USD** | every 30 days | **14 days** |
| Pro | **$49.99 USD** | every 30 days | **14 days** |

The 14-day trial preserves the Shopify-selected plan in Metrico. An Essentials trial receives Essentials entitlements; a Pro trial receives Pro entitlements. Shopify determines actual trial eligibility, including on reinstall.

## Essentials

The full product for one store, with 3 team seats and 10 top recommendations:

- money statement, product margin (Unknown shown as Unknown), fill-costs and tracking fixes
- stock and restock planning
- Metrico Pixel, storefront sessions, funnels, visitor journeys and advanced attribution
- campaign-level ad spend, ROAS and cut / scale / hold decisions on every connected channel (Meta Ads, TikTok Ads, Google Ads Beta)
- server-side purchase events to every configured provider
- weekly briefs and the session explorer
- read-only MCP / AI assistant access

Not included: ad-level reads, creatives, ad exposure, Product × Ads and cross-channel findings.

## Pro

Everything in Essentials plus:

- ad-level reads, creatives and ad exposure
- Product × Ads mapping
- cross-channel findings
- up to 50 top recommendations
- 10 team seats

Neither plan limits the number of ad channels. The exact feature mapping and the code flags that enforce it are in [BILLING_PLANS.md](BILLING_PLANS.md), which wins if the two differ.

The listing names Meta Ads, TikTok Ads and Google Ads (Beta) (Ahmed, 2026-12-10). Meta is a manual Tester beta until Meta approves the app, and Google Ads is Beta. Reviewer instructions must say how a reviewer reaches each channel ([template](SHOPIFY_REVIEWER_INSTRUCTIONS.template.md)).

## Dashboard configuration

1. Open the Metrico public app in the Shopify Partner/Dev Dashboard.
2. Create/edit the public App Pricing plans.
3. Set Essentials to exactly **34.99 USD / EVERY_30_DAYS / 14-day trial**.
4. Set Pro to exactly **49.99 USD / EVERY_30_DAYS / 14-day trial**.
5. Record the exact plan/item handles.
6. Set production environment values:
   - `SHOPIFY_APP_PRICING_ENABLED=true`
   - `SHOPIFY_PARTNER_ORG_ID`
   - `SHOPIFY_PARTNER_API_ACCESS_TOKEN`
   - `SHOPIFY_PARTNER_APP_ID`
   - `SHOPIFY_APP_HANDLE`
   - `SHOPIFY_ESSENTIALS_PLAN_HANDLE`
   - `SHOPIFY_PRO_PLAN_HANDLE`
7. Keep `SHOPIFY_BILLING_VERIFY_TTL_SECONDS` at a reasonable short reconciliation interval (default 300 seconds).

The Partner API credential must be kept server-side and have the permissions needed to read the app's active subscriptions.

## Runtime behavior

- plan selection, upgrade, downgrade, payment and cancellation UI is Shopify-hosted;
- `GET /v1/stores/:storeId/billing/portal` returns the Shopify-hosted pricing URL;
- the old local `PATCH /plan` endpoint refuses direct plan mutation while App Pricing is enabled and returns the hosted plan URL;
- the backend periodically reconciles the active Shopify subscription and also supports an owner-triggered fresh read;
- if Shopify reports no active subscription, paid access fails closed;
- verified grants remain cached only within the verification TTL (default 300 seconds); once stale, every paid API/MCP/worker guard requires successful reconciliation and fails closed on an outage;
- the billing display may retain stale data with its stale indicator during a transient Partner API outage; displayed state never bypasses paid guards;
- uninstall immediately clears Shopify credentials, cancels cached entitlement, disables Pixel/conversion destinations and revokes MCP refresh grants;
- in-flight verification can grant access only to the same active installation generation; a reinstall invalidates the old billing verification;
- a live Partner API contract for the same installed shop and a configured paid-plan handle accepts either the exact paid amount or Shopify's zero-dollar no-charge approval. Billing does not require a separate Admin API development-store check: Shopify staff/review stores need not have `partnerDevelopment=true`.

## Configuration drift protection

Recognizing a plan handle is not enough. On fresh verification Metrico also requires the Shopify subscription item to match the launch contract:

- `FlatRatePrice`
- one subscription item (the price's `active` flag describes the catalog price, not subscription activity)
- USD
- `EVERY_30_DAYS`
- Essentials = `34.99`, or `0` for a Shopify-confirmed no-charge approval
- Pro = `49.99`, or `0` for a Shopify-confirmed no-charge approval

If the Partner Dashboard still contains the old `$49/$99` configuration (or a wrong currency/period), verification fails with `SHOPIFY_PLAN_CONFIGURATION_MISMATCH` rather than silently granting access against the wrong commercial contract.

The configured trial length cannot be proven from the active-subscription price item alone. The Partner Dashboard plan must therefore be manually checked for **14 days** before App Store submission, and the end-to-end test must exercise a real development/review installation.

No-charge identification follows [Shopify's App Pricing instructions](https://shopify.dev/docs/apps/launch/billing/shopify-app-pricing#find-no-charge-subscriptions). Zero by itself, a browser parameter, or a development-store flag never grants access: the active Partner API contract, configured handle, tenant identity, USD, monthly interval, flat-rate type, single item and current installation generation remain required. Unknown plans, wrong nonzero amounts and uninstalled stores remain blocked.

## Required billing test matrix before submission

Use a development/review store and verify:

1. fresh install with no plan -> Shopify hosted pricing page;
2. start Essentials -> eligible 14-day Essentials trial;
3. start Pro -> eligible 14-day Pro trial;
4. Essentials after trial -> campaign-level reads on every channel / 10 recommendations / 3 seats / MCP, journeys and attribution, no ad-level or cross-channel findings;
5. Pro after trial -> every channel / 50 recommendations / 10 seats / ad-level, creative, Product × Ads and cross-channel findings;
6. Essentials -> Pro upgrade;
7. Pro -> Essentials downgrade: ad-level and cross-channel reads stop, nothing is deleted, seats above 3 are chosen by the Owner;
8. cancel at end of cycle;
9. canceled/expired subscription blocks paid routes and returns the Shopify plan URL;
10. uninstall/reinstall doesn't resurrect an old paid entitlement without fresh Shopify verification.

## Source of truth

- Shopify is the charging/subscription authority.
- `StoreSubscription` is a local reconciled cache used for authorization and resilience.
- `STRIDE_PLAN_CATALOG` is the application's expected commercial/entitlement contract.
- Public frontend pricing must match this contract exactly.

