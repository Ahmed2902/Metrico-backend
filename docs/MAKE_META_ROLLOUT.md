> Current integration layout: see [PROJECT_CONSOLIDATION.md](PROJECT_CONSOLIDATION.md). Native Meta/TikTok paths are restored alongside this optional Make transport; Make reports and testing now live at `/app/make-meta/*`. Manual Make credential entry is not enabled on merchant pages. The instructions below describe the earlier transport setup, not public merchant onboarding.

# Metrico Meta through Make: active implementation

The active integration now provisions **two scenarios per merchant in their own Make team**, with no default Meta connection, ad account or pixel. Each merchant connects a Make API token, authorizes Meta through Make's native editor and verifies the two configured templates in Metrico. This route requires a Make plan with API access; it is not embedded OAuth or a free-plan workaround.

## Implemented

- Store-scoped encrypted Make credentials, typed regional hosts, owner/admin controls, dedicated scenario IDs, verification and revocation on Shopify uninstall.
- Exact template checks before execution: no extra modules, altered data mappings, mixed Insights accounts or implicit pixels. No global test-account fallback.
- One on-demand Insights scenario with account/day and ad/day queries, aggregators and returned outputs. Daily automatic import, rolling refresh, snapshots without double counting, no remote requests on dashboard reads, database attempt caps and a worker lease.
- One on-demand CAPI scenario with explicit TEST/LIVE mode, five event types and matching provider acknowledgement. Existing canonical purchase, consent, source routing, stable event ID, matching retention, durable retry and entitlement checks are reused. Only Make-authenticated destinations are processed by the restored worker; unrelated native channel dispatch stays inactive.
- Purchases by default, optional funnel events, a merchant-controlled daily attempt cap, required synthetic test and overlap confirmation before activation. Customer hashes are not sent until native Make hashing semantics are independently verified.
- Connection UI with merchant-owned authorization steps, current assets, synthetic testing, report previews, usage and ledger counts. Old key-import UI/source and native provider modules remain available in source.

## Preserved developer experiments

The earlier developer scenarios `8042998` (Insights) and `8043000` (CAPI), the original test scenario and ten archived collectors remain in the developer's Make workspace. They are inactive test artifacts with developer-specific bindings. **The production backend never references these IDs or their credentials/assets.** New merchant drafts are generated from `make.blueprints.ts` with no bindings.

The earlier account/day ingress remains intact for compatibility. Its manual instructions are preserved at `docs/archive/MAKE_META_IMPORT_LEGACY.md`; it is not the active merchant onboarding path.

## Remaining acceptance / coverage boundaries

Daily performance and five-event browser-matched transport are implemented. Native creative assets, budgets/statuses, pixel quality diagnostics, cross-day reach and enhanced customer matching are not wired into this connection. The active Meta overview, campaign/ad-set/ad lists and details now read these Make snapshots. Events opens the Make CAPI ledger and Testing opens merchant-owned connection testing. These routes no longer return the Shopify-only retirement response. Native creative assets and other unsupported data are still not claimed as imported. No production Meta or Make call with shopper data has been executed by this work.

Follow [MAKE_META_TEST.md](./MAKE_META_TEST.md) for deployment order, extension publication, merchant setup, costs, report and Meta Test Events checks and a controlled purchase. Merge/deploy is left to the user after PR review and CI.

## Active merchant workspaces

`/app/ads`, `/app/ads/meta`, campaigns, ad sets, ads and their detail routes now use the store-scoped `/automation/make-meta/insights` read adapter. Account totals and ad-derived hierarchy totals stay separate. Native website purchase types are selected without adding overlapping action categories; missing action values remain unknown. Decimal arithmetic preserves imported money, and reach stays at its daily native grain. `/app/events` exposes only this store’s Make-authenticated delivery ledger, and `/app/testing` opens the active Make test/setup controls. Read-only members can inspect data without receiving mutation controls. Page views and saved-data refreshes execute no Make scenarios.
