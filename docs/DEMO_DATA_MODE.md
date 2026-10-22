# Campaign intelligence demo data

Use the **Live Data / Demo Data** control above the workspace. If there are no campaigns, the same control is offered as **Explore demo data**. Sync at least one Shopify product and variant first. No TikTok account, credentials, campaigns, or advertising payment method are needed.

The demo includes four TikTok campaigns, eight ad groups, sixteen ads, and 185 days of deterministic daily delivery and conversions. It also simulates Shopify sales, product costs, inventory, and storefront funnel aggregates so existing product economics and recommendation rules have complete inputs. Use a reporting period of up to 90 days for complete comparison history. Provider-specific unsupported capabilities (such as normalized TikTok creative retention) remain honestly unavailable.

Product and variant identities come from the currently authorized store's synchronized Shopify catalog (up to six products and two variants each). Thus the Metrico test store uses its actual Shopify IDs; production stores never read another tenant's catalog. Product names, handles, variant prices and SKUs are copied; ad identities, sales, costs and inventory are simulated. Revenue shown in demo mode is simulated commerce evidence, not real Shopify revenue.

## Boundaries

- Real authentication, store membership and subscription checks run before selecting a demo database. Demo mode does not alter billing or grant plan access.
- A request-local AsyncLocalStorage scope directs existing Prisma repositories, raw PostgreSQL queries and recommendation logic to a temporary in-memory PGlite database. The schema is generated from the application's Prisma schema during builds; there is no production database migration.
- No orders, campaigns, subscriptions, dispatch budgets, destinations, credentials or deliveries are added to merchant PostgreSQL. Demo connection rows contain a non-credential sentinel; there are no conversion destinations. Background workers never enter the request scope.
- Demo reads bypass Redis, cross-request read coalescing and live analytical caches. Browser request identity and resource caches include the mode; switching modes clears caches and remounts data consumers. In-flight responses retain the mode selected when their request began.
- `X-Metrico-Data-Mode: demo` is accepted only on supported authenticated read surfaces. Mutations, event sending, integrations, billing and other operational surfaces reject this header. The UI also hides editing controls and keeps operational pages behind an explicit switch to Live Data.
- Every demo response has `Cache-Control: no-store`, `X-Metrico-Data-Mode: demo`, and a `dataMode` metadata object; the workspace has a persistent Demo label.
- Mode selection is tab-local and store-scoped. Switching back to Live Data is immediate and writes no merchant settings. Switching datasets clears account/entity filters and returns simulated detail identities to list pages.
- The demo pool holds at most one store dataset per process, releases idle data after 15 minutes and evicts idle data when another store requests a simulation. Active requests are protected from eviction; excess concurrent stores get a retryable `DEMO_BUSY` response. Initialization is lazy and may take several seconds on the first read.

## Covered read surfaces

Overview; Marketing overview/campaigns/groups/ads; TikTok monitor; Product × Ads and product detail; performance/products/acquisition/inventory analytics; collections; commerce findings/briefs; storefront behavior and attribution aggregates; and read-only catalog/order/inventory previews all use their existing backend handlers against the same dataset.

The business brief and findings remain driven by the existing analytics and deterministic rules. Raw browser session/event replay is not manufactured. Empty weekly archives and unsupported provider capabilities remain empty rather than claiming a simulated capability the live application does not offer.

## Validation

`npm test` includes a PGlite integration suite that runs production repositories and HTTP handlers, checks overview/hierarchy/monitor parity for an identical date range, evaluates real recommendation rules, verifies Shopify identity links and absence of billing/delivery records, and checks authorization and mutation rejection.

The frontend `demo-data.spec.ts` covers the toggle, scoped request headers, cache replacement, persistence across navigation, reversal and the missing-catalog state. Deploy the backend before the frontend.
