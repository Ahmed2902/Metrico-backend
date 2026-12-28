# Returns, net revenue and return loss (AHM-183, 04.5)

Module: `src/modules/costs` (`line-economics.ts`, `return-loss.ts`, `returns.*`). The two engines are pure; the service only
loads rows and calls them. Fixtures FXT-REV-003 (30 cases) and FXT-CST-001 run through the engines.

## What it answers

| Question | Where |
| --- | --- |
| Net revenue and COGS per product, per order | `resolveLineEconomics` |
| Which COGS reverses, and why | same, rule REV-14 |
| What a return cost the merchant beyond the product | `resolveReturnLoss` |

## Rules

- **Which discounts.** With the store's `order-discount-net` switch off, the line after discounts is Shopify's discounted line
  total, which leaves out discounts on the whole order. With it on, it is the original total minus every allocation, and the
  refund follows the shared rule: a full refund within a cent per refund row comes to exactly 0, and a refund above the line's
  net is Unknown (`UNREADABLE_LINES`), never capped. The rule, and the assumption about refund subtotals, are in
  [ORDER_DISCOUNTS.md](ORDER_DISCOUNTS.md).
- **Product revenue** is the line after discounts, without customer-paid shipping, at Shopify's prices: it includes VAT when the
  store's prices do. `tax` is then `null` and the basis keeps its old label `DISCOUNTED_TOTAL_EX_TAX`. With the store switch
  `sales-without-tax` the tax inside the price is taken out, `tax` says how much, and the basis is
  `DISCOUNTED_TOTAL_WITHOUT_TAX` ([SALES_WITHOUT_TAX.md](SALES_WITHOUT_TAX.md)).
- **A return adjusts revenue only by exact refund lines** (quantity and subtotal). A refund line with no subtotal makes that
  line's net revenue Unknown. A refund that carries money but no refund lines is listed under `unallocatedRefunds` and is
  never spread across products (REV-09). The order's own sales are lower by it (`refundedOnOrder`): without the shipping in it, and without
  money that pays out goods returned earlier. Null, and the order's total Unknown, when the shipping part was never read.
- **COGS reverses** only for units Shopify confirms restocked (`restockType` RETURN, CANCEL or LEGACY_RESTOCK), units a
  courier confirms restocked (project 08), and units cancelled before fulfilment (REV-14).
- **Quantity**: the sold quantity is the original `quantity`; refund rows are counted once. `currentQuantity` is only a
  cross-check (`CURRENT_QUANTITY_MISMATCH`), so a refund is never deducted twice (COM-11).
- **Missing unit cost is Unknown**, never zero. An order total is `INCOMPLETE` with a `knownSubtotal` when anything is Unknown.
- **Exchanges**: a replacement's revenue counts only with a Shopify transaction value (`SHOPIFY_TRANSACTION`); otherwise it is
  flagged `REPLACEMENT_VALUE_MISSING` and stays Unknown. The replacement's COGS counts and it adds no revenue of its own.
- **The product's own cost is never part of return loss.** A recoverable, restocked product is not a loss (its COGS is
  reversed). A lost product stays in COGS exactly once. Not inspected means Unknown.
- **Return loss** is the merchant-borne extra: `OUTBOUND_SHIPPING_RETAINED`, `RETURN_SHIPPING`, `HANDLING`, `RESTOCKING`,
  `INSPECTION`, `PACKAGING`. Each entry needs evidence (a Bosta charge, or a merchant entry with a reference).
- **Recognition**: a cost counts on the day it is confirmed. Until then it is pending (`PENDING_CONFIRMATION`).
- **Append-only**: a reversal is a negative entry pointing at the event it reverses (`reverses`); a correction points at the
  event it corrects. A replayed `eventId` counts once.
- **No conversion**: amounts keep their currency. A foreign-currency entry shows in `totalsByCurrency` and the single total
  is withheld.
- Return loss never changes the original sale, refund metrics or revenue reversal metrics.

## API (mounted under `/v1/stores/:storeId/costs`)

| Method and path | Role | Notes |
| --- | --- | --- |
| `GET /returns/orders/:orderId` | member | Line economics, return loss, inspection and cost history for one order |
| `PUT /returns/orders/:orderId/inspection` | owner/admin | `{ condition: RECOVERABLE \| LOST, note? }` |
| `POST /returns/orders/:orderId/costs` | owner/admin | Merchant cost. `reference` required. 201 new, 200 replay. Negative amount needs `reverses` |
| `GET /returns/open?from&to&page&limit` | member who may see money | Returned orders nobody checked yet: the orders that keep "Return loss" and net profit Unknown on the Money screen. Newest order first (with the return setting on: the orders that still need an answer, then those that count by the setting, each newest first), 50 a page (at most 100). Without `from` and `to`: every open return. With them: orders whose sale is dated in that range, so by the day the courier closed the parcel, or the day the order was placed when it has no closed parcel. An inspection or a recorded cost takes the order off the list |
| `GET`/`PUT /returns/setting` | member who may see money reads, who may edit costs changes | `{ backInStockUnlessLost }`: unchecked returns count as back in stock ([RETURN_DEFAULT.md](RETURN_DEFAULT.md)) |
| `GET /returns/products?from&to&days` | member | Net revenue and COGS per product with `unknownRevenueLines` and `unknownReasons`, `totals` over every product, and return-loss totals for the range |

Courier charges are written by the courier sync through `returnsService.recordCourierCharge` (source `BOSTA_CHARGE`,
idempotent by event id). No HTTP route accepts them.

## Storage

`ReturnInspection` (one per order) and `ReturnLossCost` (append-only events, unique per store and `eventId`). Migration
`20261215000000_return_loss`; both tables have RLS on and no anon or authenticated grants. The Shopify `shop/redact` purge
deletes both explicitly.

## Open decisions

1. **REV-07 and tax.** Decided by Ahmed on 25 December 2026: VAT is left out of sales and profit, behind a store switch
   ([SALES_WITHOUT_TAX.md](SALES_WITHOUT_TAX.md)).
2. **Exchange facts have no database source yet.** The engine takes exchanges as input; nothing in the service feeds it, so
   exchange handling is engine-tested only.
3. **Courier returns need project 08.** The engine accepts `courierReturns`; the service does not pass any until the courier
   sync stores confirmed restocks.
4. **Packaging cost** is not configured anywhere yet, so it shows under `omittedComponents`.

## Verification labels

- Implemented and tested: both engines, the 30 FXT-REV-003 cases, the service against a real database, the routes, the purge.
- Documented: Shopify refund and restock semantics (from the fixture catalogue).
- Needs real-account verification: that a live Shopify refund's `restockType` and subtotal match these assumptions. For the
  subtotal this means a real order with a whole-order discount and a partial refund: no store is switched on before it.
