# Q1–Q459 backend implementation inventory: evidence pass (AHM-108, AHM-5)

Source of rules: Stable Rule IDs index in Linear (167 active IDs). Searched `src`, `tests`, `prisma` and `docs` for each literal rule ID, on `main` (`1aca974`) and on the consolidated Phase 1 branch (PR #230).

**What this is and is not.** A rule ID found in a path is evidence that the code or tests name the rule. It is not proof the rule is correctly or completely implemented, and a rule missing from the search can still be implemented without citing its ID. Classification (Reuse, Extend, Consolidate, New build, Retire) is not assigned: that needs a person to read each rule against its code. Rules with no reference are listed as **Not found at inspected SHA**, not as New build.

> **Update (AHM-168):** every rule now has a status and a target issue in [RULE_CLASSIFICATION.md](RULE_CLASSIFICATION.md). The evidence below is the older pass and is kept as it was.

## Summary by domain

| Domain | Rules | Code and tests | Code only | Tests only | Docs only | Not found |
| -- | -- | -- | -- | -- | -- | -- |
| ADS | 16 | 0 | 0 | 0 | 1 | 15 |
| BILL | 4 | 0 | 0 | 0 | 0 | 4 |
| COM | 12 | 5 | 3 | 0 | 0 | 4 |
| FX | 6 | 0 | 2 | 0 | 0 | 4 |
| GEO | 6 | 0 | 0 | 0 | 2 | 4 |
| IAM | 10 | 0 | 0 | 0 | 0 | 10 |
| INV | 25 | 1 | 0 | 0 | 0 | 24 |
| PRV | 4 | 0 | 0 | 0 | 0 | 4 |
| REV | 21 | 3 | 3 | 2 | 0 | 13 |
| RPT | 15 | 0 | 0 | 0 | 0 | 15 |
| SHP | 19 | 0 | 0 | 0 | 0 | 19 |
| SYNC | 15 | 2 | 9 | 0 | 0 | 4 |
| SYS | 9 | 0 | 0 | 1 | 0 | 8 |
| TZ | 5 | 2 | 0 | 1 | 2 | 0 |
| **Total** | 167 | 13 | 17 | 4 | 5 | 128 |

## One row per rule

`New` = files that reference the rule on the Phase 1 branch but not on `main`.

| Rule ID | Rule (as in index) | Evidence | Files on main | New | Example paths |
| -- | -- | -- | -- | -- | -- |
| SYS-01 | Shopify owns order, catalog, price, discount, tax, refund, actual transaction and inventory facts. | Not found | 0 | 0 | not found at inspected SHA |
| SYS-02 | Bosta owns operational shipment, delivery, customer return and exchange status when connected. | Not found | 0 | 0 | not found at inspected SHA |
| SYS-03 | Ad providers provide spend and attribution evidence, not canonical Shopify revenue. | Not found | 0 | 0 | not found at inspected SHA |
| SYS-04 | Integrations are read-only; no automatic stock, purchasing, campaign or budget changes. | Not found | 0 | 0 | not found at inspected SHA |
| SYS-05 | Reuse/consolidate existing Metrico services; no parallel analytics engine. | Not found | 0 | 0 | not found at inspected SHA |
| SYS-06 | Analytics reads never trigger provider imports. | Not found | 0 | 0 | not found at inspected SHA |
| SYS-07 | Recommendations are deterministic, evidence-backed, explain finding/reason/next check. | Not found | 0 | 0 | not found at inspected SHA |
| SYS-08 | Tenant isolation, idempotency, durable webhooks, source revisions and privacy compliance apply throughout. | Not found | 0 | 0 | not found at inspected SHA |
| SYS-09 | \[SUPERSEDED 2026-11-23 by the  revision near the end of this document: country-based gating no longer applies; the stable ID is retained.\] | Referenced in tests only | 0 | 1 | `tests/fixtures/purchase-optimization.ts` |
| COM-01 | Separate order existence, payment, fulfillment, courier delivery, return, demand eligibility and revenue eligibility. | Referenced in code only | 0 | 2 | `src/modules/commerce/order-facts.ts` |
| COM-02 | Every genuine Shopify order contributes to demand regardless of payment/COD or courier outcome. | Referenced in code and tests | 0 | 4 | `src/modules/commerce/commerce.engine.ts`; `src/modules/commerce/order-facts.ts`; `tests/fixtures/purchase-optimization.ts` |
| COM-03 | Test orders are excluded from commercial metrics and demand. | Referenced in code and tests | 0 | 3 | `src/modules/commerce/order-facts.ts`; `tests/fixtures/purchase-optimization.ts` |
| COM-04 | B2B/wholesale is included by default and filterable. | Not found | 0 | 0 | not found at inspected SHA |
| COM-05 | Legitimate manual orders are included; attribute only with reliable evidence. | Not found | 0 | 0 | not found at inspected SHA |
| COM-06 | Duplicate orders are flagged, never merged/deleted by analytics. | Referenced in code only | 0 | 2 | `src/modules/commerce/order-facts.ts` |
| COM-07 | Shopify edits update live analytics while preserving original values and edit history. | Referenced in code only | 0 | 2 | `src/modules/commerce/order-facts.ts` |
| COM-08 | Gift-card issuance is not product revenue; redeemed products count once. | Not found | 0 | 0 | not found at inspected SHA |
| COM-09 | Payment state does not determine demand eligibility. | Referenced in code and tests | 0 | 5 | `src/modules/commerce/commerce.engine.ts`; `src/modules/commerce/order-facts.ts`; `tests/fixtures/purchase-optimization.ts` |
| COM-10 | Shopify cancellation/Bosta delivery conflicts are preserved and flagged; no automatic financial treatment before resolution. | Referenced in code and tests | 0 | 4 | `src/modules/commerce/order-facts.ts`; `tests/fixtures/purchase-optimization.ts`; `tests/modules/commerce/order-facts.test.ts` |
| COM-11 | Do not double-deduct Shopify current line quantities and refund rows. | Not found | 0 | 0 | not found at inspected SHA |
| COM-12 | Unknown/unavailable source facts remain Unknown; never silently zero-fill. | Referenced in code and tests | 0 | 3 | `src/modules/commerce/order-facts.ts`; `tests/fixtures/purchase-optimization.ts` |
| REV-01 | With Bosta connected, revenue is recognized only on confirmed delivery. | Referenced in code and tests | 0 | 3 | `src/modules/commerce/order-facts.ts`; `tests/modules/commerce/order-facts.test.ts` |
| REV-02 | With Bosta not connected, eligible Shopify orders create Assumed revenue immediately at Shopify order creation (zero-day cutoff), regardless | Referenced in code and tests | 0 | 6 | `src/modules/commerce/order-facts.ts`; `src/modules/commerce/revenue-timeline.ts`; `tests/fixtures/purchase-optimization.ts` |
| REV-03 | Expected revenue is delivered/assumed plus eligible pending orders, excluding cancelled/returned, without probability weighting. | Referenced in code and tests | 0 | 3 | `src/modules/commerce/revenue-timeline.ts`; `tests/fixtures/purchase-optimization.ts` |
| REV-04 | Maintain delivery/event-date business performance and original Shopify order-cohort performance. | Referenced in code only | 0 | 3 | `src/modules/commerce/order-facts.ts`; `src/modules/commerce/revenue-timeline.ts` |
| REV-05 | Return/reversal is recorded on actual return-event date and updates original cohort. | Referenced in code only | 0 | 2 | `src/modules/commerce/order-facts.ts` |
| REV-06 | A later cancelled/declined return restores value on the reversal event date and updates original cohort. | Referenced in code only | 0 | 2 | `src/modules/commerce/order-facts.ts` |
| REV-07 | Product revenue excludes customer-paid shipping and includes applicable tax after discounts. | Not found | 0 | 0 | not found at inspected SHA |
| REV-08 | Product-level return adjustment uses only exact, confirmed quantities and values. | Not found | 0 | 0 | not found at inspected SHA |
| REV-09 | Unknown partial-return item allocation remains Unknown at product level. | Not found | 0 | 0 | not found at inspected SHA |
| REV-10 | Bosta-confirmed customer return reverses revenue even without Shopify Return/refund. | Not found | 0 | 0 | not found at inspected SHA |
| REV-11 | Shopify refund transactions are supplementary evidence; never deduct the same value twice. | Not found | 0 | 0 | not found at inspected SHA |
| REV-12 | Exchange/replacement financial value comes only from actual Shopify replacement and payment transactions. | Not found | 0 | 0 | not found at inspected SHA |
| REV-13 | Missing replacement transaction/value is flagged; do not invent products or amounts. | Not found | 0 | 0 | not found at inspected SHA |
| REV-14 | COGS reverses only when returned units are confirmed restocked or unfulfilled units are cancelled. | Not found | 0 | 0 | not found at inspected SHA |
| REV-15 | Missing/incomplete cost is Unknown with coverage; never zero. | Not found | 0 | 0 | not found at inspected SHA |
| REV-16 | Include only actual evidenced merchant-borne Bosta charges in order-level contribution. Do not infer fees from shipment status. Keep custome | Not found | 0 | 0 | not found at inspected SHA |
| REV-17 | Later Bosta delivery replaces the Assumed state without double-counting revenue or demand. | Referenced in tests only | 0 | 1 | `tests/fixtures/purchase-optimization.ts` |
| REV-18 | Keep event/correction history; current analytics may recalculate without rewriting immutable old report snapshots. | Referenced in tests only | 0 | 1 | `tests/fixtures/purchase-optimization.ts` |
| SHP-01 | Bosta is first courier; design provider-neutral shipment model. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-02 | Auto-match only exact, unique Shopify order reference. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-03 | Never auto-match solely by phone, amount, name or geography. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-04 | Ambiguous/missing reference remains unmatched until review/manual link. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-05 | Manual link/unlink/correction is allowed with role authorization and append-only audit history. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-06 | One Shopify order can have multiple shipments. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-07 | Order is delivered only when all required shipments are delivered. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-08 | Recreated shipment remains recorded and is linked as successor; do not overwrite/delete. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-09 | Duplicate shipments/events are deduplicated and never double-counted. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-10 | Preserve provider source status; unknown status normalizes to Unknown, never infer delivery/return. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-11 | Latest verified courier status wins, including reversals; reversal is flagged. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-12 | Return-to-sender before customer delivery is failed/RTS, not a customer return. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-13 | Bosta customer return triggers reversal on return-event date. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-14 | Exchange is operationally linked; financial replacement facts come only from Shopify. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-15 | Keep latest operational state and minimal immutable transition evidence needed for event dates/audit; do not mirror exhaustive history. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-16 | During outage retain last confirmed status and show stale warning; do not infer a new status. | Not found | 0 | 0 | not found at inspected SHA |
| SHP-17 | New orders created while Bosta is connected that have no verified shipment match remain Pending/Unverified. Do not classify them as courier- | Not found | 0 | 0 | not found at inspected SHA |
| SHP-18 | An order that already had an Assumed revenue entry before Bosta connected remains Assumed through connection and completed history import wh | Not found | 0 | 0 | not found at inspected SHA |
| SHP-19 | Import all provider history available within the configured API budget/limits using resumable, bounded sync. | Not found | 0 | 0 | not found at inspected SHA |
| INV-01 | Shopify is read-only inventory source of truth. | Not found | 0 | 0 | not found at inspected SHA |
| INV-02 | Keep on-hand, available, committed, reserved, damaged and supported unavailable states distinct. | Not found | 0 | 0 | not found at inspected SHA |
| INV-03 | Only active locations confirmed fulfills-online-orders=true contribute to online stock. | Not found | 0 | 0 | not found at inspected SHA |
| INV-04 | fulfills-online-orders=null is not true. | Not found | 0 | 0 | not found at inspected SHA |
| INV-05 | With no confirmed online-fulfilling location, online stock is Unknown, not zero; physical stock remains visible. | Not found | 0 | 0 | not found at inspected SHA |
| INV-06 | Untracked stock stays Unknown; honor continue-selling policy. | Not found | 0 | 0 | not found at inspected SHA |
| INV-07 | Returned stock changes only when Shopify confirms actual restock/stock adjustment. | Not found | 0 | 0 | not found at inspected SHA |
| INV-08 | Restock ordered is informational only; incoming-stock reconciliation is excluded from forecast calculations. | Not found | 0 | 0 | not found at inspected SHA |
| INV-09 | Preserve sparse historical snapshots, skip redundant unchanged observations and disclose history gaps. | Not found | 0 | 0 | not found at inspected SHA |
| INV-10 | Demand analysis defaults to 30 days and is configurable. | Not found | 0 | 0 | not found at inspected SHA |
| INV-11 | Demand includes all genuine orders regardless of payment/courier outcome; exclude tests. | Referenced in code and tests | 0 | 5 | `src/modules/commerce/commerce.engine.ts`; `src/modules/commerce/order-facts.ts`; `tests/fixtures/purchase-optimization.ts` |
| INV-12 | Do not count stockout days as zero demand or infer missed demand without evidence. | Not found | 0 | 0 | not found at inspected SHA |
| INV-13 | New/irregular/low-sample products show uncertainty; never use unrelated product averages. | Not found | 0 | 0 | not found at inspected SHA |
| INV-14 | Product calendar-day restock lead time overrides store default; variants inherit product value. | Not found | 0 | 0 | not found at inspected SHA |
| INV-15 | Optional safety buffer is days of demand, with store default and product override. | Not found | 0 | 0 | not found at inspected SHA |
| INV-16 | Show projected stockout date separately from safety-buffer breach date. | Not found | 0 | 0 | not found at inspected SHA |
| INV-17 | Critical = projected stockout before replenishment; Warning = cover within lead time + buffer; else Informational. | Not found | 0 | 0 | not found at inspected SHA |
| INV-18 | Suggest replenishment review at lead time + buffer; never place orders or change stock automatically. | Not found | 0 | 0 | not found at inspected SHA |
| INV-19 | Inventory valuation = on-hand quantity × effective variant cost; show on-hand and sellable valuations separately. | Not found | 0 | 0 | not found at inspected SHA |
| INV-20 | Missing cost shows known subtotal, coverage and incomplete total; never zero-fill. | Not found | 0 | 0 | not found at inspected SHA |
| INV-21 | Damaged/unavailable physical stock is separately visible in valuation where supported. | Not found | 0 | 0 | not found at inspected SHA |
| INV-22 | Insufficient history suppresses unsupported turnover, slow-mover and forecast outputs. | Not found | 0 | 0 | not found at inspected SHA |
| INV-23 | Discontinued products retain historical analytics but receive no replenishment/ad-growth suggestions until reactivated. | Not found | 0 | 0 | not found at inspected SHA |
| INV-24 | Product/ad recommendations require reliable product mapping; never guess shared spend allocation. | Not found | 0 | 0 | not found at inspected SHA |
| INV-25 | Low stock on one product does not imply pausing a whole campaign unless campaign-wide constraint is evidenced. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-01 | Valid platform click ID establishes paid evidence even without UTMs. | Referenced in docs only | 0 | 1 | not found at inspected SHA |
| ADS-02 | Attribution window is 30 days inclusive at exact boundary. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-03 | Last eligible paid click across platforms gets financial credit. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-04 | Earlier eligible paid clicks remain assists. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-05 | Same-platform last eligible click wins. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-06 | Direct/organic visit does not overwrite an eligible paid click. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-07 | No view-through attribution. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-08 | Late evidence recalculates attribution but preserves original and revised history. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-09 | Attribute only to highest verifiable hierarchy. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-10 | Shared/unmapped/ambiguous spend is never assigned to products by guess. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-11 | Provider conversion/value without Shopify order remains provider-only, never a fake sale. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-12 | Stale ad data does not hide Shopify financial results; suppress only dependent recommendations. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-13 | Spend corrections update actual spend date, not import date, with audit history. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-14 | Click capture/persistence is constrained by Shopify Web Pixel/browser capabilities and consent; no fingerprinting or consent bypass. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-15 | Report only provider dimensions actually supported; do not claim false Meta/TikTok/Google parity. | Not found | 0 | 0 | not found at inspected SHA |
| ADS-16 | Product × Ads economics require reliable mapping and compatible currency. | Not found | 0 | 0 | not found at inspected SHA |
| GEO-01 | Use order/shipment delivery destination, not current customer profile or warehouse. | Referenced in docs only | 0 | 1 | not found at inspected SHA |
| GEO-02 | Normalize verified aliases while preserving original source values. | Not found | 0 | 0 | not found at inspected SHA |
| GEO-03 | Hierarchy is Governorate → city/area → district; use most detailed verified level. | Not found | 0 | 0 | not found at inspected SHA |
| GEO-04 | Unknown district does not remove verified governorate/city. | Not found | 0 | 0 | not found at inspected SHA |
| GEO-05 | Low-volume regions remain visible with count warnings; no strong rankings/recommendations. | Not found | 0 | 0 | not found at inspected SHA |
| GEO-06 | Do not infer exact address/district from broad or unreliable evidence. | Referenced in docs only | 0 | 1 | not found at inspected SHA |
| FX-01 | Use one consistent reliable published daily reference source. | Referenced in code only | 0 | 2 | `src/modules/fx/fx-rates.ts` |
| FX-02 | Convert spend using rate on actual ad spend date, not import date. | Not found | 0 | 0 | not found at inspected SHA |
| FX-03 | Missing day carries forward latest preceding published rate with a visible flag. | Not found | 0 | 0 | not found at inspected SHA |
| FX-04 | Preserve source/rate versions; verified historical corrections recalculate affected current reports with audit trail. | Not found | 0 | 0 | not found at inspected SHA |
| FX-05 | Keep full precision; round only for display/export. | Not found | 0 | 0 | not found at inspected SHA |
| FX-06 | Never combine currencies without verified rate and visible source/date. | Referenced in code only | 0 | 2 | `src/modules/fx/fx-rates.ts` |
| RPT-01 | Saved views are personal by default; team sharing optional. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-02 | Preserve filters/date/comparison/columns/sorting/grouping. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-03 | Reopen last saved/used view for each report. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-04 | Export all filtered rows, not only visible page. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-05 | Exports state period, timezone, currency, filters, generation time, methodology and limitations. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-06 | Weekly period is Sunday–Saturday; monthly is calendar month, in store timezone. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-07 | Only completed periods are eligible. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-08 | Snapshots immutable; repeated generation for same report/period/source revision returns existing snapshot. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-09 | Late corrections create a separate revised snapshot linked to original. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-10 | Report library retention is 12 months. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-11 | Public links are fixed aggregate-only snapshots, work for holders without Metrico login, no default expiry, immediately revocable. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-12 | Missing optional source discloses a gap; block only sections/claims genuinely requiring missing facts. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-13 | Mandatory privacy erasure overrides immutability for subject-level information; redact/purge affected artifacts while retaining only lawful  | Not found | 0 | 0 | not found at inspected SHA |
| RPT-14 | Viewer may inspect reports but cannot export detailed datasets or manage public access. | Not found | 0 | 0 | not found at inspected SHA |
| RPT-15 | Optional expiry/access logs may be evaluated; no-expiry default changes only after explicit decision. | Not found | 0 | 0 | not found at inspected SHA |
| SYNC-01 | Internal provider response-payload budget = 100 MB/store/store-local day. | Referenced in code only | 0 | 1 | `src/modules/usage-budget/usage-budget.policy.ts` |
| SYNC-02 | Each provider integration hard cap = 25 MB/store/day. | Referenced in code only | 0 | 1 | `src/modules/usage-budget/usage-budget.policy.ts` |
| SYNC-03 | Share eligible unused allocation without allowing an integration over its own hard cap. | Referenced in code only | 0 | 1 | `src/modules/usage-budget/usage-budget.policy.ts` |
| SYNC-04 | Pause only the integration at cap; other integrations may use eligible budget. | Referenced in code only | 0 | 1 | `src/modules/usage-budget/usage-budget.policy.ts` |
| SYNC-05 | Reserve budget for webhook-triggered reconciliation; no bypass of store-wide cap. | Referenced in code only | 0 | 2 | `src/modules/usage-budget/usage-budget.policy.ts`; `src/modules/usage-budget/usage-budget.service.ts` |
| SYNC-06 | At store cap stop provider API reads but continue durable incoming webhook receive/verify/queue; defer provider fetch reconciliation. | Referenced in code only | 0 | 1 | `src/modules/usage-budget/usage-budget.policy.ts` |
| SYNC-07 | Internal daily budget resets at midnight in store timezone. | Referenced in code and tests | 0 | 4 | `src/modules/intelligence/intelligence.dates.ts`; `src/modules/usage-budget/usage-budget.policy.ts`; `tests/modules/intelligence/core/timezone-schedule.fxt-tz-001.test.ts` |
| SYNC-08 | Every scheduled daily provider sync or reconciliation (Shopify, Bosta, Meta, TikTok, Google Ads and FX reference-rate refresh) runs at 03:00 | Referenced in code and tests | 0 | 3 | `src/modules/intelligence/intelligence.dates.ts`; `tests/modules/intelligence/core/timezone-schedule.fxt-tz-001.test.ts` |
| SYNC-09 | Incremental sync resumes from last successful watermark with overlap; missed cycles recover from that watermark. | Not found | 0 | 0 | not found at inspected SHA |
| SYNC-10 | Respect provider retry hints and exponential backoff; exhausted attempts resume next scheduled cycle. | Not found | 0 | 0 | not found at inspected SHA |
| SYNC-11 | Webhooks are durable, deduplicated, queued and retried. | Not found | 0 | 0 | not found at inspected SHA |
| SYNC-12 | Stale after 26 hours; show last sync and suppress dependent recommendations. | Referenced in code only | 0 | 1 | `src/modules/usage-budget/usage-budget.policy.ts` |
| SYNC-13 | Supabase plan usage is distinct from Metrico provider API-read budget; measure uncached/cached egress, DB size and Storage object size indep | Referenced in code only | 0 | 1 | `src/modules/usage-budget/usage-budget.policy.ts` |
| SYNC-14 | Never throttle/delete durable incoming webhooks or queues to preserve API-read quota; defer provider reads. | Referenced in code only | 0 | 1 | `src/modules/usage-budget/usage-budget.policy.ts` |
| SYNC-15 | Cache/revision invalidation is tenant-scoped; analytics reads never import. | Not found | 0 | 0 | not found at inspected SHA |
| IAM-01 | One Shopify store per workspace; no multi-store rollups. | Not found | 0 | 0 | not found at inspected SHA |
| IAM-02 | Roles: Owner, Admin, Analyst, Viewer. | Not found | 0 | 0 | not found at inspected SHA |
| IAM-03 | Owner controls ownership and billing. | Not found | 0 | 0 | not found at inspected SHA |
| IAM-04 | Admin manages workspace/team/settings/integrations/audit except owner-only transfer. | Not found | 0 | 0 | not found at inspected SHA |
| IAM-05 | Analyst uses analytics/reports/exports and can manage integrations. | Not found | 0 | 0 | not found at inspected SHA |
| IAM-06 | Viewer is read-only and cannot export detailed data or manage integrations. | Not found | 0 | 0 | not found at inspected SHA |
| IAM-07 | Backend permission checks are authoritative; frontend hiding is not enforcement. | Not found | 0 | 0 | not found at inspected SHA |
| IAM-08 | Member removal revokes access immediately while preserving audit actor history. | Not found | 0 | 0 | not found at inspected SHA |
| IAM-09 | Audit important integration, setting, shipment-link, report, public-link and membership changes. | Not found | 0 | 0 | not found at inspected SHA |
| IAM-10 | Store-level member assignment is unnecessary in single-store workspace. | Not found | 0 | 0 | not found at inspected SHA |
| BILL-01 | Plan includes explicit seat entitlement separate from role type. | Not found | 0 | 0 | not found at inspected SHA |
| BILL-02 | Essentials includes exactly 3 total seats and Pro includes exactly 10, both including Owner. Enabled members and pending invitations reserve | Not found | 0 | 0 | not found at inspected SHA |
| BILL-03 | Verify Shopify Billing creation/approval/trial/decline/reinstall/cancel/expiry/downgrade/webhook lifecycle. | Not found | 0 | 0 | not found at inspected SHA |
| BILL-04 | Entitlement API checks fail closed for unknown subscription state but recover safely from transient verification failures. | Not found | 0 | 0 | not found at inspected SHA |
| PRV-01 | Explicitly test customers/data_request, customers/redact, shop/redact and app uninstall topics. | Not found | 0 | 0 | not found at inspected SHA |
| PRV-02 | Redaction tombstones prevent later sync/backfill from recreating erased data. | Not found | 0 | 0 | not found at inspected SHA |
| PRV-03 | One tenant's erasure never affects another tenant. | Not found | 0 | 0 | not found at inspected SHA |
| PRV-04 | Disconnect/uninstall stops new access/sync and preserves permitted data; mandatory erasure still executes. | Not found | 0 | 0 | not found at inspected SHA |
| TZ-01 | Store IANA timezone controls analytics day/week/month boundaries and daily budget reset. | Referenced in code and tests | 0 | 4 | `src/modules/intelligence/intelligence.dates.ts`; `tests/modules/intelligence/core/timezone-schedule.fxt-tz-001.test.ts` |
| TZ-02 | All scheduled daily syncs run at 03:00 store-local time, one shared schedule for every provider. No provider has a fixed Africa/Cairo schedu | Referenced in tests only | 0 | 2 | `tests/fixtures/purchase-optimization.ts` |
| TZ-03 | Persist timestamps UTC; render/aggregate in store-local time. | Referenced in docs only | 0 | 1 | not found at inspected SHA |
| TZ-04 | Sunday–Saturday week is evaluated in store timezone, including DST/month/year edges. | Referenced in docs only | 0 | 2 | not found at inspected SHA |
| TZ-05 | The 03:00 store-local schedule uses the shared timezone utility for DST. If 03:00 does not exist on a local day, run at the next valid local | Referenced in code and tests | 0 | 7 | `src/modules/commerce/order-facts.ts`; `src/modules/intelligence/intelligence.dates.ts`; `tests/fixtures/purchase-optimization.ts` |
| REV-19 | Recognition and no-double-counting:** recognize each approved return-loss cost in order contribution/net result only when incurred and confi | Not found | 0 | 0 | not found at inspected SHA |
| REV-20 | Condition-based product/packaging treatment:** inspection evidence distinguishes recoverable from lost/unrecoverable products. Recoverable p | Not found | 0 | 0 | not found at inspected SHA |
| REV-21 | Actual cost evidence, provenance and allocation:** include actual/evidenced packaging, outbound shipping retained by courier, merchant-paid  | Not found | 0 | 0 | not found at inspected SHA |
