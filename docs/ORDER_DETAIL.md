# Order sidebar: one call for everything

`GET /v1/stores/:storeId/orders/:orderId/detail` (any store member, active subscription) returns everything the order
sidebar shows. The Shopify order is required (404 without it). Every other section is read on its own and is either
`{ state: 'AVAILABLE', data }` or `{ state: 'UNAVAILABLE', code, reason }`, so one failing source never hides the rest and a
missing number is never shown as 0.

| Key | Source | Notes |
| --- | --- | --- |
| `order` | `GET /integrations/shopify/orders/:id` | Dates, statuses, money, discount codes, line items (with `netTotal` and `netDiscount`, see [ORDER_DISCOUNTS.md](ORDER_DISCOUNTS.md)), refunds with line items |
| `costs` | `GET /costs/orders/:id` | COGS per line, coverage, Unknown reasons |
| `shipping` | `GET /costs/shipping/orders/:id` | Shipping cost with its source (courier fee, setting, Unknown) |
| `paymentFees` | `GET /costs/payment-fees/orders/:id` | Actual vs estimated fees |
| `profit` | Money | What the profit statement counts for this order: `{ currency, row, returnLoss }`. `row` is the order's row of [`/profit-and-loss/orders`](PROFIT_AND_LOSS.md) (`amounts`, `missing`, `delivery`), with VAT out where Money takes it out and only the costs of a refused order. `row.delivery` `PENDING`: with the courier, so it counts nowhere yet and `amounts` is what it brings if it arrives. `UNAVAILABLE / NOT_COUNTED`: cancelled, a test order or in another currency. A page shows this and adds up nothing itself |
| `courier` | `GET /shipments/orders/:id` | Outcome, customer return, shipments. `UNAVAILABLE / NEEDS_COURIER` without a courier |
| `customer` | order | `kind` NEW / RETURNING / UNKNOWN (never guessed), `orderNumber`, `daysToConversion` |
| `region` | order region | `UNAVAILABLE / REGION_NOT_CAPTURED` until region capture has run |
| `flags[]` | derived | `TEST_ORDER`, `B2B_ORDER`, `CANCELLED`, `HAS_REFUNDS`, `FULFILLED_NO_SHIPMENT`, `REGION_UNMATCHED` |

`GET /v1/stores/:storeId/shipments/:shipmentId` is the shipment sidebar: courier fields (fee and COD null when not reported,
with an `unknown` object giving the reason), the linked order, the status history (`statusHistory`, oldest first) and the
link history. No receiver details are stored or returned.

## Refusal risk on open COD orders (AHM-302)

`GET /v1/stores/:storeId/orders/refusal-risk` lists cash-on-delivery orders that have not shipped and whose buyer refused parcels from this store before. Advice only: Metrico does not hold, cancel or message anyone.

```json
{ "state": "AVAILABLE", "note": "…", "historyDays": 365, "openCodOrders": 12, "buyerUnknown": 3, "truncated": false,
  "orders": [{ "orderId": "…", "name": "#1042", "createdAt": "…", "refusedOrders": 2, "finishedOrders": 3, "label": "Refused before: 2 of last 3" }] }
```

- `NEEDS_COURIER`: no courier is connected; the counts are null. `UNKNOWN`: none of the open orders has a customer to match (guest orders, or customer sync is off).
- The buyer is matched by `Order.customerKey`, the store-scoped hash that already exists. It is never returned, never compared across stores, and no name, phone or address is read. It is not offered to AI tools (MCP).
- Counted: the buyer's 10 newest finished orders in 365 days. A flag needs at least one refusal and a third of those orders refused. Parcels that came back because of the courier or a store mistake (by the courier's own wording) are left out; a return with no stated reason counts as a refusal.
- A buyer who orders as a guest with a different phone or email is a different customer in Shopify, so this can miss repeat refusers.
