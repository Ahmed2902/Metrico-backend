# Metrico: native integrations, commerce and Make

This is the current source map after consolidating the October 19 changes. The base already contains the merged Make A/B experiment (#178 backend / #124 frontend). This change restores selected pre-pivot behavior without reverting those merges or the new commerce schema, API, worker and UI.

| Capability | Backend | Frontend |
| --- | --- | --- |
| Automatic Shopify analyses: sales changes, discounts, refund cohorts, stock/size availability, basket associations, briefs | `/v1/stores/:storeId/commerce/*` and commerce worker | Home, Findings, Inventory, Sales changes, Refunds, Discounts, Bought together, Weekly briefs |
| Native Meta/TikTok login, asset selection, sync, disconnect and tracking setup | `/v1/integrations/{meta,tiktok}` callbacks and `/v1/stores/:storeId/integrations/{meta,tiktok}/*` | Connections; real provider OAuth buttons |
| Native advertising reports, hierarchy, creatives, mappings and Product × Ads | Existing analytics and intelligence routes | Marketing and Advertising findings |
| Original business dashboard, performance and product economics | Existing analytical read models | Analytics → Business overview / Performance / Product economics; product → Product economics & detailed analytics |
| Native delivery status and explicit provider tests | `/v1/stores/:storeId/conversion-delivery/*` | Events and Testing |
| Saved Make snapshots and Make CAPI ledger | Existing `/automation/make-meta` service and stored facts | Make reports (`/app/make-meta/*`) |
| A → B → A account-routing proof of concept | Existing GET/POST `/automation/make-meta/http-poc` | Connections, only for the allowlisted development store and owner/admin |
| Separate merchant credential-request experiment | Existing `/automation/make-meta/http-poc/merchant-request` and `/merchant-status` | Existing experiment panel; feature access still depends on Make |
| Read-only advisor / analytical MCP plus newer commerce MCP | Original `stride_*` tools plus `metrico_get_*` commerce tools | Existing MCP connection and consent |

## Existing webhooks and collectors

- Shopify webhook registration, HMAC validation, persistent receipt queue, retry processing and reconciliation remain in place at the existing `/v1/integrations/shopify` routes.
- TikTok callback and `/v1/integrations/tiktok/webhooks` are mounted again; the existing signature-validation path and queue worker are restored.
- The Make HTTP A/B webhook remains an opaque **server-side** URL. Its fixed account allowlist, three-runs/hour limit, response account checks and no-persistence contract are unchanged. No webhook is called just by opening Connections.
- Existing `/v1/automation/meta-insights` import ingress remains mounted; this consolidation does not rotate its secrets or enable a scenario.
- The authenticated Metrico Pixel collector remains in place. Browser and signed-cart recovery endpoints are restored. Consented matching can use either a verified Make binding or an active native Meta/TikTok live destination; without either, normal storefront analytics and all five UTMs remain available.

## Delivery and source boundaries

There is one conversion enqueue/dispatch worker pair, using the existing canonical ledger and consent/withdrawal, plan, routing and expiry checks. The dispatcher chooses the saved destination transport: native Meta, native TikTok, or verified Make. It does not run an additional Make-only dispatcher over the same queue. The unique `(storeId, provider, externalId)` destination key keeps one saved transport per pixel/dataset. Make's explicit synthetic test, overlap confirmation and attempt limits remain in force.

Make report reads remain database-only. Native report views use their original read models. Neither snapshot source is silently added to the other, and A/B experiment results remain unsaved test results. Refund cohorts describe recorded refunds, not proof of physical returns. Missing costs remain unknown; restoring old economics views does not make contribution a fully observed net-profit figure.

## Onboarding and external access

Connections restores the native Meta/TikTok authorization buttons. It does not ask merchants for a Make team ID or API token. The old manual Make setup code is retained but is not enabled on merchant pages. Existing saved Make connections can still be tested and managed at `/app/make-meta/testing`.

This does **not** implement public merchant Make OAuth. The A/B experiment uses two already-authorized fixed test connections and proves neither arbitrary merchant onboarding nor CAPI. Make Partner/Enterprise credential requests remain a separate experiment. Native provider app/account access requirements are unchanged. Google OAuth UI and direct integration routes remain withheld.

## Restoration and release

1. Merge/deploy the consolidated backend first, then frontend. No new schema migration is required by this consolidation. Keep all current commerce/Make migrations.
2. The earlier Shopify-only cutover migration erased app-held provider credentials and disabled destinations. Source restoration cannot recover erased credentials: affected native Meta/TikTok logins must be authorized again. Old destinations are not automatically reactivated.
3. Republish the existing `stride-browser-signals` theme extension with its existing UID if browser pairing and signed cart recovery are needed. The restored bridge remains consent/destination gated; Make destinations have browser events disabled. Do not add competing browser trackers for the same pixel.
4. Keep existing backend A/B environment values. No merchant supplies them. Test A → B → A in Connections. Empty report rows prove only the selected branch responded.
5. Validate provider login/selection, one controlled routed checkout, withdrawal/disconnect, and actual provider acknowledgement after deployment. Local mocks and CI do not establish live permissions, customer matching, ad attribution or Make approval.

The `.disabled` archive and its manifest are unchanged. No archive is imported at runtime. The native implementation is restored at active source paths, alongside the newer code.
