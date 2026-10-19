# Shopify-only commerce release

Historical baseline: optional Meta reporting and CAPI through merchant-owned Make workspaces were subsequently added on 2026-10-19. The advertising-retirement statements below describe the earlier cutover. Use [MAKE_META_TEST.md](./MAKE_META_TEST.md) and [MAKE_META_ROLLOUT.md](./MAKE_META_ROLLOUT.md) for the current deployment, active matching gates, costs and coverage. The native provider routes and theme browser pixel remain inactive.

Metrico now derives commerce findings from Shopify orders, refunds, discounts, variants and observed inventory. Core analysis needs no advertising accounts, costs, supplier lead times, spreadsheets or merchant-entered planning settings.

## Included

- Reconciled paid-order product sales and period-change contributors, including separate unit and realized-price/mix effects.
- Variant availability and observed-sales-weighted gaps.
- Matched-age refund cohorts, product/variant refund pressure and separate recent refund activity.
- Allocated discount intensity and dependency findings.
- Distinct-product basket associations with sample and lift gates.
- Stock runway scenarios and slow-stock observations with automatic inventory coverage checks.
- Reviewable findings, automatic evaluations, persisted weekly briefs and read-only commerce MCP tools.

GET `/v1/stores/:storeId/commerce/snapshot?days=7|28` returns a versioned evaluation with readiness, source windows and limitations. `fresh=true` requests recomputation. GET `/commerce/briefs` returns the last 12 weekly briefs. PATCH `/commerce/findings` accepts only a current finding key and OPEN/REVIEWED/DISMISSED/RESOLVED. Authentication, store membership and active subscription remain required. Stable finding keys preserve explicit merchant review states across evaluations; this release does not infer that a merchant action caused an improvement.

## Advertising retirement and compatibility

Meta, TikTok, Google Ads, advertising analytical routes, advertising reconciliation, browser authorization and conversion delivery are removed from the active HTTP/worker/MCP product. The theme advertising bridge is inert and new analytics pixels never enable advertising matching. Older pixel requests are stripped of browser matching and advertising identifiers at ingestion. Shopify source/order utilities and legacy provider schemas remain internally where privacy deletion and retained historical migrations still reference them; they are not exposed as live integrations. Google account sign-in is separate from Google Ads.

The migration disables provider connections, clears app-held provider/destination tokens and marks pending conversion deliveries SKIPPED. It intentionally does not drop historical provider tables during the application cutover. This disables Metrico's connections, not the merchant's advertising accounts or unrelated Shopify marketing apps. Do not roll back to a build that resumes advertising dispatch. Restore only with an explicit migration/reconnection decision; cleared credentials are not recoverable from this migration.

Shopify order, line, refund, variant, connection and inventory changes invalidate persisted evaluations using database generations. An evaluation whose source generation changed is retried and cannot overwrite fresher invalidation. Order deletion also erases stored briefs for the affected store. Store deletion cascades all commerce evaluations and briefs. Historical briefs contain aggregated evidence, not customer contact information.

Both existing subscription prices and the 14-day trial remain unchanged. The two plans include the six core analyses and weekly briefs. Existing first-party Visitor Journeys and path exploration remain Pro features. No paid-channel selection remains in the live product.

## Merge and deployment order

These backend and frontend PRs form one product cutover. Merge/deploy the backend first so its additive schema and commerce endpoints exist, then merge/deploy the frontend. The previous frontend's advertising screens cease working after the backend cutover; complete the paired deployment before merchant testing. Existing Azure deployment automation applies Prisma migrations before application startup. Keep the single combined API/worker container configuration: the registered commerce worker must run for evaluations and weekly briefs to update automatically.

Deploy the revised Shopify pixel and inert theme extension using the existing Shopify CLI release workflow, preserving extension UIDs. Until the extension release completes, the backend already blocks advertising browser authorization and conversion dispatch and strips matching data from old ingestion. Do not enable the retired advertising bridge. The pixel's existing conservative consent declarations remain; core commerce features are independent of browser capture.

No production migration, merge or deployment was performed by the implementation agent. Remove obsolete provider environment secrets from Azure/GitHub after the cutover; they are no longer required. Keep Shopify credentials, JWT/session settings, database configuration and Shopify token encryption.

## Merchant validation after both deployments

1. Open Metrico from Shopify Admin. Confirm store authorization and subscription still work with no advertising setup.
2. In Connections, confirm catalog/inventory and order/refund history synchronized. Check Data coverage. A test-only development store may correctly have zero real paid orders.
3. Compare 7 and 28 completed days with Shopify paid product sales, excluding shipping/tax and using the displayed sale-cohort refund convention. Inspect product contributors and discounts. Unpaid/COD, cancelled and test orders are not treated as paid sales.
4. Review Inventory. Missing, stale, untracked and continue-selling inventory must not receive false stockout/runway findings. Change a tracked variant in the test store and confirm invalidation/recalculation after Shopify webhook processing.
5. Inspect refund cohorts and recent refund activity. Cohorts need order access covering 90 days; first-party inventory history only accumulates after actual observations. No-history states are expected, not failures.
6. Open Findings, inspect evidence and change a review state. Refresh and confirm it persists. Bundle suggestions require at least 100 qualifying baskets, 10 pair orders and lift >= 1.5. No suggestions on a tiny store is expected.
7. After the worker evaluates the store, open Weekly briefs. The latest completed week should appear automatically once sufficient synchronized evidence exists.
8. Refresh the MCP tool list/reconnect an existing client, request a snapshot and inspect inventory/refund/basket tools. Advertising tools must not be advertised.
9. Verify advertising connection, account-selection, conversion-testing and campaign endpoints are unavailable. Check logs for the commerce worker and absence of advertising-delivery work.

## Technical verification

Meaningful automated coverage includes financial/refund reconciliation, matched refund ages, zero versus unknown data, sparse samples, currency/timezone boundaries, stock policy/freshness, basket popularity and deduplication, concurrent read coalescing, generation races, tenant authorization and retired routes. The migration test applies the full schema in embedded PostgreSQL; existing concurrent indexes are created non-concurrently only in that isolated test harness. The new migration is executed unchanged. Live Shopify orders, extension publication, production billing and Azure rollout still require the merchant validation above.

Safety limits currently withhold findings for evaluations above 50,000 observed orders or 20,000 variants; large basket/history limits are disclosed. Stock runway is a scenario at recent rates, not a forecast, reorder quantity or supplier-aware plan. Product net sales are not profit. Historical reports reflect latest synchronized order state; past order edits cannot be reconstructed as an immutable ledger.
