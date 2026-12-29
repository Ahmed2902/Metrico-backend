# How Metrico calculates, and what it is based on

One place for the rule behind each figure, the practice it follows, and where Metrico is different on purpose. The details stay in the
document of each feature. Checked against the sources below on 28 December 2026.

| Figure | Rule | Practice it follows |
| --- | --- | --- |
| Net sales | Product lines after all discounts, without VAT and shipping, less what was given back | IFRS 15: money collected for a third party (VAT) is not revenue. Shopify: net sales = gross sales − discounts − returns |
| Money given back without an item | Off net sales, whole. No product carries it (REV-09). Refunded shipping is taken out first, and so is money that pays out goods returned earlier (`orderRefund`) | Shopify books it as an order adjustment in returns |
| Average order value | (Gross sales − discounts) ÷ orders placed, before anything was given back, without VAT and shipping | Shopify's average order value |
| Blended ROAS, MER | Net sales ÷ ad spend of every channel | Sales without VAT, so the number can be held against the break-even |
| Break-even ROAS | 1 ÷ what is left of a sale before ads, as a share of net sales | Contribution margin |
| Profit after product cost, after order costs, after ads | The contribution ladder of docs/MONEY_IN_OUT.md | CM1, CM2, CM3 |
| Sale with a courier | Counts when it is delivered. A refused parcel is no sale and keeps the cost of its trip | IFRS 15: revenue when the customer has the goods |
| Product cost | Goes with the sale. Comes back only when the item is back in stock | IAS 2: cost of goods sold with the revenue |
| VAT the business gets back | Not a cost, in expenses, fees and product costs. VAT it does not get back is one (docs/VAT.md) | IAS 2 and the usual treatment of input VAT |
| VAT on ad bills | Its own line, only when it is not got back and the merchant said the rate. ROAS keeps the reported spend; break-even counts the VAT | The platforms report spend without VAT and bill it on top |
| Payments and what is still to pay | With VAT, whatever the answer above | A payable is the whole invoice |
| Monthly and yearly costs | Spread over the days they cover. Cash takes them whole | Accrual accounting |
| Sales pace, days of stock | Units a day over the days with stock. Days without stock are left out | Usual demand planning |
| Reorder point | Pace × (lead time + safety buffer) | Reorder point = lead time demand + safety stock |
| Customer value, payback | On contribution, not on sales. Compared with the cost of a new customer | LTV on margin |
| Weeks | Sunday to Saturday, in the store's timezone (TZ-04) | The store's own rule |

A figure that cannot be read is Unknown, never 0. That is stricter than any of the sources.

## Different on purpose

- **When a return counts.** Metrico lowers the month of the sale, Shopify's reports the day of the return, and IFRS 15 asks for an estimate of
  returns at the time of sale. Metrico's way gives the true result of a month's orders, so a finished month can still change. Closing a month
  keeps its figures (docs/MONTH_CLOSING.md). REV-05 and SHP-13 ask for the return event date as well: that second timeline is not built for
  the courier (docs/RULE_CLASSIFICATION.md).
- **Without a courier** a sale counts when it is ordered, as Assumed (REV-02).
- **A return with an item** counts at the value of the item, not at the money paid back. A kept restocking fee is therefore not seen as income.
- **ROAS of one ad platform** is what the platform reports. Its own sales figure can have VAT and shipping in it.

## Not known to Metrico

- VAT on the costs entered before expenses and on custom costs per item: they count as they were entered.
- Freight and customs of a stock purchase that nobody entered. Entered, they are in the cost of the goods, as IAS 2 has it (docs/COST_MODEL.md, "Stock orders set the unit cost").

## Sources

- IFRS 15 and IAS 2: https://www.ifrs.org/issued-standards/list-of-standards/
- Shopify's sales report and its fields: https://help.shopify.com/en/manual/reports-and-analytics/shopify-reports/report-types/default-reports/sales-report and https://help.shopify.com/en/manual/reports-and-analytics/shopify-reports/report-types/analytics-fields
- Order adjustments of a refund: https://shopify.dev/docs/api/admin-graphql/latest/objects/OrderAdjustment
- Reorder point: https://www.shopify.com/blog/safety-stock-vs-reorder-point
- VAT on ads in Egypt: https://ads.tiktok.com/help/article/egypt-vat
