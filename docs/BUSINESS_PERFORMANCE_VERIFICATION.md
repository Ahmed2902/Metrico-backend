# Shopify-only Business Performance: backend verification (AHM-115)

Checked against the consolidated Phase 1 branch. "Unit" means a test that runs in `npm test`. "DB" means `tests/modules/business-performance/business-performance.db.test.ts`, which runs only with `RUN_DB_TESTS=true` and a Postgres database.

| # | Acceptance criterion | Evidence | Result |
| -- | -- | -- | -- |
| 1 | API totals and states match fixture facts | `business-performance.service.test.ts` (demand and Assumed at creation, unknown amounts, other currency, cancelled); `order-facts.test.ts`; `revenue-timeline.test.ts`; fixtures FXT-COM-001, FXT-REV-001, FXT-TZ-001 | Unit passes. FXT-REV-002 is not in the catalogue yet |
| 2 | Works with Bosta, Meta, TikTok and Google Ads disconnected | The module imports only commerce, feature-flag, date and its own repository code. It has no provider client import | Verified by inspection. No test asserts it |
| 3 | Assumed is separate from Pending and courier-confirmed | `order-facts.test.ts` ("courier connection (REV-02)") | Unit passes |
| 4 | Cohort uses order-created time. Event date is separate and uses the store timezone | `revenue-timeline.test.ts`, `order-facts.test.ts` ("uses the store timezone") | Unit passes |
| 5 | Missing cost, mapping and coverage stay Unknown | `business-performance.service.test.ts` ("keeps unknown amounts out of sums") | Unit passes. The read model has no cost data yet, so nothing can default to zero |
| 6 | Store currency and timezone returned consistently | `business-performance.service.test.ts` | Unit passes |
| 7 | Replaying a read does not duplicate or mutate facts | `revenue-timeline.test.ts` ("idempotent on replayed orders"). The read path only selects | Unit passes |
| 8 | Store isolation, roles and entitlements | Route stack: `requireAuth`, `requireStoreMembership`, `requireActiveSubscription`. DB test covers store scoping | **Not run**: DB test needs Postgres. No HTTP-level test of the middleware stack |
| 9 | No hidden courier or ad-account dependency | Same as 2 | Verified by inspection |

## Not verified
- The DB test was skipped here: no Postgres server in this environment. Run it in CI with `RUN_DB_TESTS=true`.
- No HTTP-level test proves the route returns 404 with the `canonical-finance-read` flag off, or 403 for another store's ID.
- FXT-REV-002 is part of AHM-62's verification and is not in the fixture catalogue.

Because of these gaps AHM-115 should stay open until the DB test passes in CI and the two missing tests exist.
