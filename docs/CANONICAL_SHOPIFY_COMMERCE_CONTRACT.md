# Canonical Shopify commerce contract (v1)

Issues: AHM-9 (contract), AHM-11 (eligibility/demand), AHM-62 (immediate Assumed revenue),
AHM-12 (timelines). Rules: COM-01..COM-12, REV-02..REV-04, INV-11, TZ-01..TZ-04.
Fixtures: FXT-COM-001, FXT-REV-001 (Shopify-only cases).
Code: `src/modules/commerce/order-facts.ts`, `revenue-timeline.ts`.

Excluded from this contract: courier-backed REV-01, REV-05, REV-06 and TZ-05, courier ingestion,
inventory-location aggregation, ad attribution, FX and regional semantics. Shopify fulfillment is
never treated as delivery.

## Identity and edits

Orders are keyed by `(storeId, shopifyOrderId)` (`canonicalOrderKey`). An edit updates the same
identity; it never creates a second order (COM-06, COM-07).

## Separate facts (COM-01)

| Fact            | Values                                                           |
| --------------- | ---------------------------------------------------------------- |
| existence       | GENUINE, TEST, UNKNOWN                                           |
| payment         | PAID, PARTIALLY_PAID, PENDING, UNPAID, REFUNDED, VOIDED, UNKNOWN |
| cancelled       | boolean (source `cancelledAt` retained)                          |
| refund          | NONE, PARTIAL, FULL, UNKNOWN                                     |
| demandEligible  | true, false, null (Unknown)                                      |
| revenueEligible | true, false, null (Unknown)                                      |
| revenueState    | ASSUMED, PENDING_UNVERIFIED, DELIVERED, EXCLUDED, UNKNOWN        |

## Rules

- **Demand (COM-02, COM-03, COM-09, INV-11):** every genuine order, except test orders. Payment,
  COD, cancellation and courier outcome never suppress demand.
- **Revenue (REV-02):** with no courier connected, an eligible order is ASSUMED at the Shopify
  order-created instant, with no waiting cutoff, whatever its payment state. ASSUMED is never
  DELIVERED.
- **Courier connected (Phase 2 inputs, shape fixed now):** a previously Assumed order stays
  ASSUMED until a verified matched outcome; a new unmatched order is PENDING_UNVERIFIED.
- **Excluded:** test, cancelled, and verified returned/cancelled/failed orders. Source cancellation,
  refund and courier facts are kept so reversals stay auditable. A cancellation/delivery conflict is
  flagged, not resolved (COM-10).
- **Unknown (COM-12):** missing classification, payment, refund or amount stays null/UNKNOWN;
  amounts that are missing are counted in `unknownAmountOrders`, never summed as zero.
- **Timelines (REV-04):** two series from the same facts: event date (when the state took effect)
  and original-order cohort date (Shopify created time in the store timezone; never moves).
  Expected revenue (REV-03) = Assumed + Pending/Unverified + Delivered, no probability weighting.
  Replaying the same order is idempotent.

## Consumers

`analyzeCommerce` now counts unpaid/COD orders as inventory demand (`sold28`) while paid-sales
metrics stay paid-only; orders with `demandEligible: false` are skipped.

## Not yet wired

Persisting the derived facts and exposing them through the read API belongs to AHM-86/118/119/120.
