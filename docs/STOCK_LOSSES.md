# Lost or damaged stock

A merchant records pieces that were lost or damaged in the store's own hands. They were paid for when they were bought and were
never sold, so without this their cost is in no profit figure.

- **What it costs:** pieces × what one piece cost at the end of that day, from the same resolver as the cost of goods sold
  (docs/COST_MODEL.md: the last stock order that arrived, then the product cost). A later correction of the product cost is
  followed. The merchant can type another cost for one piece, and then that one stays.
- **Cost not known:** the entry is refused with `STOCK_LOSS_NEEDS_COST` until a cost for one piece is typed. It is never 0.
- **Where it counts:** in the profit of its day, as the group "Lost or damaged stock" of the expenses in the profit and loss, in Money
  in and out, and in Costs and expenses (kind and source `STOCK_LOSS`). A closed month keeps its figures.
- **Where it does not:** it is no payment, so it is not in the bills, the cash plan or the VAT.
- **Not for returns.** Goods a customer sent back, damaged or not, are counted in Returns. Entering them here counts them twice.
- **Stock numbers:** Shopify stays the source of the stock on hand. Metrico changes nothing there.

| Route (under `/v1/stores/:storeId/costs`) | Who | What |
| --- | --- | --- |
| `GET /stock-losses?from&to` or `?days` | `viewMoney` | `{ range, currency, total, units, losses[] }` |
| `POST /stock-losses` | `editCosts` | `{ clientRequestId?, date, variantId, units, reason: LOST or DAMAGED, unitCost?, notes? }` |
| `DELETE /stock-losses/:id` | `editCosts` | takes it out of every total; the row stays as history |

## Packaging in the wrong place

Packaging belongs in one place: a cost per piece or per order (`cost items`), or an expense. `GET /business-performance/costs-and-expenses`
answers `warnings[]` for the month, by the names the merchant typed (English or Arabic). A warning never changes a figure.

- `PACKAGING_COUNTED_TWICE`: a cost per order or piece and an expense are both packaging. The profit is probably too low.
- `PACKAGING_NOT_IN_PROFIT`: packaging was bought as stock (a line that is no product) and nothing else counts it. The profit is
  probably too high.

While an expense is typed, the hint `PACKAGING_ALREADY_COUNTED` says the first before it is saved.
