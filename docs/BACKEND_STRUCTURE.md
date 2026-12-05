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
  It reports only; CI shows the result. The last AHM-239 PR turns the rules into errors.
- `npm run deps:report` prints each violation with the file that causes it.

## Baseline (backend main after PR #243, with `src/lib/store-dates.ts`)

| Check | Count |
| --- | --- |
| Deep cross-module imports | 89 |
| Imports that go to a higher layer | 13 |
| Modules in one dependency cycle | 10 (advertising, analytics, billing, conversion-delivery, google-ads, intelligence, meta, pixel, shopify, tiktok) |

## Restructure progress

| Step | Module | Status |
| --- | --- | --- |
| 1 | `src/lib/store-dates.ts` shared helpers, dependency check (report only) | Merged (PR #244) |
| 2 | `intelligence`: folders `core/`, `rules/`, `metrics/`, `read/`, `recommendations/`, `data-quality/`, `inventory-planning/`, and `index.ts` | Merged (PR #245) |
| 3 | `analytics`: folders `core/`, `dashboard/`, `advertising-analytics/`, `ad-exposure/`, `commerce/`, `product-ads/`, `collections/`, `creative-retention/`, `product-leaderboard/`, `reports/`, `tiktok-monitor/`, and `index.ts` | Merged (PR #246) |
| 4a | `advertising`: folders `read/`, `write/`, `projection/`, `paid-entity/`, `scope/`, `provider/`, `reconciliation/`, and `index.ts`. Breaking the advertising/analytics/intelligence cycle is step 4b. | This PR |

Note on `index.ts` while the cycle exists: `src/modules/intelligence/index.ts` lists the public surface,
but other modules still import the deep paths. Importing the barrel from inside the 10-module cycle makes
ESM initialise a module before its dependency (`IntelligenceCommerceReadRepository is not a constructor`
in 41 test files). Consumers switch to the barrel in the step that breaks the cycle, so the deep-import
count above does not drop until then.

`tiktok-monitor/` stays inside `analytics` for now. Its routes are mounted by the analytics router, so moving it to `tiktok/` or `advertising/` is part of the step that breaks the cycle.
