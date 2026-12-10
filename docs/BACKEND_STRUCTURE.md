# Backend structure and import rules (AHM-239)

Work in progress: this file is finished when the last AHM-239 PR merges. It already records the rules the
checks use and today's baseline, so each PR can show it going down.

## Layers

A lower layer never imports a higher one.

1. `src/lib`: shared helpers (database client, caches, `store-dates.ts` for store-timezone dates).
2. Platform: auth, billing, stores, feature-flags, usage-budget, sync-health, integrations, ad-connections, meta-beta-access.
3. Providers: shopify, meta, tiktok, google-ads (later bosta).
4. Domain: commerce, advertising, intelligence, pixel, conversion-delivery, reconciliation, fx, geo, business-knowledge, demo.
5. Interfaces: mcp, analytics read APIs, business-performance.

The layer lists live in `.dependency-cruiser.cjs`. They are my reading of the AHM-239 text; edit the file if a module belongs elsewhere.

## Folder pattern

Inside a module: `module/<area>/<area>.controller|service|repository|schema|types.ts`. Only the module's `*.routes.ts`, its main types
and an `index.ts` stay at the top level. Other modules import only from `modules/<name>/index.ts`. Services call repositories;
raw SQL stays in repositories or `*.queries.ts` next to them.

## Checks

- `npm run deps:check` runs the layer and deep-import rules (dependency-cruiser) and a module-level cycle check.
  Every rule is an error and CI runs it in the `verify` job, so a new cycle, a deep cross-module import or an import from a higher layer fails the build.
- `npm run deps:report` prints each violation with the file that causes it.

## Baseline (backend main after PR #243, with `src/lib/store-dates.ts`)

| Check | Count |
| --- | --- |
| Deep cross-module imports | 89 |
| Imports that go to a higher layer | 13 |
| Modules in one dependency cycle | 10 (advertising, analytics, billing, conversion-delivery, google-ads, intelligence, meta, pixel, shopify, tiktok) |

After step 4b: 92 deep cross-module imports, 12 imports to a higher layer, 11 modules in the cycle (`analytics-core` joins it through its imports of `shopify` and `ad-connections`; it leaves the cycle when those are broken in steps 5 to 7). The three-way advertising / analytics / intelligence cycle is down to one edge.

## Restructure progress

| Step | Module | Status |
| --- | --- | --- |
| 1 | `src/lib/store-dates.ts` shared helpers, dependency check (report only) | Merged (PR #244) |
| 2 | `intelligence`: folders `core/`, `rules/`, `metrics/`, `read/`, `recommendations/`, `data-quality/`, `inventory-planning/`, and `index.ts` | Merged (PR #245) |
| 3 | `analytics`: folders `core/`, `dashboard/`, `advertising-analytics/`, `ad-exposure/`, `commerce/`, `product-ads/`, `collections/`, `creative-retention/`, `product-leaderboard/`, `reports/`, `tiktok-monitor/`, and `index.ts` | Merged (PR #246) |
| 4a | `advertising`: folders `read/`, `write/`, `projection/`, `paid-entity/`, `scope/`, `provider/`, `reconciliation/`, and `index.ts`. Merged (PR #247) |
| 4b | Lower the shared read models so `advertising`, `intelligence` and `analytics` no longer form a cycle: new domain module `analytics-core` (metrics, shared helpers, analytics repository, commerce analytics, creative video retention, store context reader); Product x Ads unified service and repository move to `intelligence/product-ads/`. Merged (PR #248) |
| 5 | `tracking-core` (new platform module: acquisition rules, pixel privacy and types, purchase policy, checkout proof, cart receipt signing, pixel source invalidation) so `shopify` and `meta` no longer import `pixel` or `conversion-delivery`; `conversion-delivery` folders `delivery/`, `routing/`, `signals/`, `setup/`, `providers/`; `pixel/health/`. Merged (PR #249) |
| 6 | `mcp`: folders `oauth/`, `middleware/`, `protocol/`, `tools/`. `google-ads`: folders `mapping/`, `sync/`, `evidence/`, `shared/`; both get an `index.ts`. Merged (PR #250) |
| 7 and 8 | Split by responsibility: `meta-mapping.resolver` into `resolver/` (index, catalog, ad); pure helper blocks extracted from `pixel-attribution`, `pixel-behavior`, `pixel-journey`, `unified-product-ads`, `intelligence` services and the Product x Ads and Meta collection mapping repositories. Merged (PR #251) |
| 9 | Rename `legacy-`/`unified-`/`canonical-` files | Done |
| 10a | Break the remaining cycles: `advertising-store` (platform: canonical ad writers, projections, account scope, metric support, evidence types); provider controllers call manual sync through `ad-connections/provider-sync-port`; the provider registry moves to `analytics/provider-evidence`; `shopify-development-store` moves into `shopify`; `analytics.schema` moves to `analytics-core/schema`. Merged (PR #253) |
| 10b | Every cross-module import goes through the module's `index.ts` (167 files rewritten, 29 modules have an index); layer assignments updated (`demo` is platform, `business-knowledge` is interfaces); all rules are errors and CI enforces them. | This PR |

Note on `index.ts` while the cycle exists: `src/modules/intelligence/index.ts` lists the public surface,
but other modules still import the deep paths. Importing the barrel from inside the 10-module cycle makes
ESM initialise a module before its dependency (`IntelligenceCommerceReadRepository is not a constructor`
in 41 test files). Consumers switch to the barrel in the step that breaks the cycle, so the deep-import
count above does not drop until then.

`tiktok-monitor/` stays inside `analytics` for now. Its routes are mounted by the analytics router, so moving it to `tiktok/` or `advertising/` is part of the step that breaks the cycle.

### 4b: what is left of the advertising / analytics / intelligence cycle

Before: advertising -> analytics (8 imports), advertising -> intelligence (1), intelligence -> analytics (4), plus the allowed upward edges.
After: one edge goes the wrong way, `advertising/provider/advertising.provider.ts` -> `analytics/core/analytics.workspace.ts`.
The Meta evidence provider class sits inside the advertising provider registry and reads through the analytics workspace.
The fix is to invert the registry (each provider module registers itself from the composition root), which belongs with the provider modules in steps 6 and 7.
`IntelligenceContextReadRepository` lives in `analytics-core/read/` now.

### Step 5: pixel / conversion-delivery / shopify

The `pixel` <-> `conversion-delivery` cycle is gone. `conversion-delivery` no longer imports `pixel`; `pixel` imports `conversion-delivery` (browser signals, cart recovery) in one direction.
`shopify` and `meta` no longer import `pixel` or `conversion-delivery`; they import `tracking-core`, which sits in the platform layer and imports only `lib` and generated Prisma types.
The cart receipt signing and verification moved out of `conversion-delivery/signals/cart-recovery.ts` into `tracking-core/policy/cart-receipt.ts` (code unchanged); `cart-recovery.ts` keeps the recovery schema and the authorisation query.

After step 5: 92 deep cross-module imports, 9 imports to a higher layer, two cycles left:
`billing` <-> `shopify`, and one group of eight (advertising, analytics, conversion-delivery, google-ads, intelligence, meta, pixel, tiktok).

## Files over about 600 lines

Every file below is one class or one list whose parts call each other or are mocked by name in tests. Splitting them needs a seam first, so each waits for the work that rewrites it.

| File | Lines | Why it stays whole for now |
| --- | --- | --- |
| `conversion-delivery/delivery/conversion-delivery.repository.ts` | 989 | One repository; methods call each other and tests spy on them. Split with the conversion-delivery rework. |
| `google-ads/google-ads.service.ts` | 818 | One sync service; phases share state. Split with the Google Ads work. |
| `analytics-core/read/analytics.repository.ts` | 703 | One read repository, used through its class by many callers. |
| `billing/billing.service.ts` | 664 | One service; entitlement checks call each other. |
| `demo/demo.fixture.ts` | 654 | Fixture data, no logic. Replaced by the frontend demo-data work. |
| `meta/mapping/meta-mapping.repository.ts` | 651 | One repository; tests spy on its methods. |
| `intelligence/core/intelligence.repository.ts` | 638 | One repository. Rebuilt by the Findings registry (03.2). |
| `intelligence/rules/intelligence.rules.ts` | 632 | The rule list. Rebuilt by the Findings registry (03.2). |
| `shopify/read/shopify-read.repository.ts` | 630 | One read repository. |
| `analytics/core/analytics.repository.ts` | 621 | One repository (formerly `canonical-analytics`). |
| `intelligence/core/intelligence.service.ts` | 615 | Helpers already extracted; the rest is one orchestrating class. |
| `analytics-core/commerce/commerce-analytics.service.ts` | 612 | One service. |
| `shopify/shopify.service.ts` | 608 | One service. |
| `mcp/tools/mcp-tools.ts` | 605 | The tool list. Renamed in 10.1. |
| `pixel/attribution/pixel-attribution.repository.ts` | 604 | One repository. |

## Step 9: `legacy-` / `unified-` / `canonical-` names (done)

Decision (Ahmed, 2026-12-05): the plain twins get a `meta-` prefix and the `canonical-` files lose theirs. The `canonical-finance-read` flag was then removed (always on); it only gated the Business Performance endpoint, not the choice between `meta-*` and canonical readers.

What changed (files only; class and function names are unchanged):

- Plain twins of the canonical readers: `analytics-core/read/analytics.repository.ts`, `analytics-core/creative-retention/creative-video-retention.service.ts` and `intelligence/core/intelligence.repository.ts` are now `meta-*`. Their `canonical-` partners took the plain names (`analytics/core/analytics.repository.ts`, `creative-video-retention.service.ts`, `intelligence/read/intelligence.repository.ts`).
- `canonical-paid-media.read.*` is now `paid-media.read.*`.
- Every `unified-*` file dropped the prefix, for example `advertising/read/advertising.service.ts`, `intelligence/product-ads/product-ads.service.ts` and `intelligence/recommendations/decision.service.ts`. `unified-analytics.controller.ts` became `product-ads-analytics.controller.ts` because it serves the Product x Ads and decision endpoints.
- Matching test files were renamed the same way.
- The two `legacy-` files stay, marked `@deprecated`, with removal tracked in AHM-240.

Later: the `meta-*` readers are still the live readers behind `analytics-core` and `intelligence` (the flag never selected between them), so they are not dead code; replacing them is separate work.

### After step 10a

The module-level cycle check reports **no cycles** (29 module nodes). 93 deep cross-module imports and 2 imports to a higher layer remain; those are the work left before the checks can fail CI.
Two things to know:
- `advertising-reconciliation.service.ts` registers itself with `ad-connections/provider-sync-port` when it loads. The API router imports it, so the Meta, TikTok and Google Ads `/sync` endpoints work as before; a router that mounts a provider without the reconciliation router would throw "Provider sync requester is not registered".
- `TikTokWebhookService` no longer imports the reconciliation service. Its only call, `markTikTokUrgent`, was already a no-op, and the service keeps that behaviour with a local no-op.

### After step 10b: enforced

`npm run deps:check` reports no violations and no cycles, and CI fails on any.
Rules in force: a module imports another module only through `modules/<name>/index.ts`; a lower layer never imports a higher one; no module cycles. Type-only imports are erased at build time, so the check does not count them.
Notes for future work:
- A module's `index.ts` is its public surface. Add a name there when another module needs it. Imports inside a module stay relative.
- Barrels load a module's whole file set. Tests that mock one file of a module (for example `vi.mock('.../billing.middleware.js')`) must provide every export the other modules use at load, or mock the barrel (`.../billing/index.js`) instead. Four tests were changed for this.
- The rules cover `src/modules` only. `src/routes.ts`, `src/workers.ts` and the middleware folder still import deep paths; they are the composition root.

### Data access only in repositories (enforced)

No `*.service.ts` file imports the Prisma client any more (the last 27 services were moved in four PRs, steps 14-17). ESLint bans `lib/prisma` imports in every service file with no exceptions, so new data access has to go through a `*.repository.ts` file. The former baseline list in `eslint.config.js` is gone.
