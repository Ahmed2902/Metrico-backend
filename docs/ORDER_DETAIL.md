# Order sidebar: one call for everything

`GET /v1/stores/:storeId/orders/:orderId/detail` (any store member, active subscription) returns everything the order
sidebar shows. The Shopify order is required (404 without it). Every other section is read on its own and is either
`{ state: 'AVAILABLE', data }` or `{ state: 'UNAVAILABLE', code, reason }`, so one failing source never hides the rest and a
missing number is never shown as 0.

| Key | Source | Notes |
| --- | --- | --- |
| `order` | `GET /integrations/shopify/orders/:id` | Dates, statuses, money, discount codes, line items, refunds with line items |
| `costs` | `GET /costs/orders/:id` | COGS per line, coverage, Unknown reasons |
| `shipping` | `GET /costs/shipping/orders/:id` | Shipping cost with its source (courier fee, setting, Unknown) |
| `paymentFees` | `GET /costs/payment-fees/orders/:id` | Actual vs estimated fees |
| `courier` | `GET /shipments/orders/:id` | Outcome, customer return, shipments. `UNAVAILABLE / NEEDS_COURIER` without a courier |
| `customer` | order | `kind` NEW / RETURNING / UNKNOWN (never guessed), `orderNumber`, `daysToConversion` |
| `region` | order region | `UNAVAILABLE / REGION_NOT_CAPTURED` until region capture has run |
| `flags[]` | derived | `TEST_ORDER`, `B2B_ORDER`, `CANCELLED`, `HAS_REFUNDS`, `FULFILLED_NO_SHIPMENT`, `REGION_UNMATCHED` |

`GET /v1/stores/:storeId/shipments/:shipmentId` is the shipment sidebar: courier fields (fee and COD null when not reported,
with an `unknown` object giving the reason), the linked order, the status history (`statusHistory`, oldest first) and the
link history. No receiver details are stored or returned.
