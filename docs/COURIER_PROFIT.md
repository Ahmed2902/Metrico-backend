# Profit with a courier

Decided by Ahmed on 2026-12-27: with a courier connected, a sale counts when the courier delivers it, on every page that shows profit, and shipping costs what the courier charged (REV-01, REV-02, REV-05, REV-16, REV-17). Without a courier nothing changes. Store flag `courier-profit`, on for every store; a store can be switched off and then counts as before.

## What counts

| Order | Sale | Costs | Day |
| --- | --- | --- | --- |
| Delivered (courier-confirmed) | yes | all of them | the day it was delivered |
| Refused, or returned after delivery | no | shipping, fees and other order costs. No product cost: the goods came back, and damage is the return loss | the day the courier closed it |
| Refused, then cancelled in Shopify | no | the same: the trip was still paid for | the same |
| On its way, or no parcel yet | not yet: `pendingDelivery` | not yet | listed in the month it was placed |
| Placed before the courier was connected, no final outcome | yes, Assumed | all of them | the day it was placed, whatever Shopify says about fulfilment |
| Cancelled, never sent | no | no | not counted |

An order placed up to 365 days before a range counts in it when its parcel was closed in it. `MoneyService.defaultBasis` decides, `basisLevel` picks the orders and `revenue-basis.ts` holds the rules. `total.orders` is the number of sales, so an order the customer never received is not in "profit per order".

## Shipping cost

An order placed since the courier was connected uses the courier's own fee. That also replaces a source the merchant chose before the courier. A source chosen after it wins. A fee the courier has not reported is Unknown, never 0 and never what the customer paid. Orders from before the courier keep their source.

## Where it applies

- Money, Home, month pace, health score, guardrails, findings, break-even of ads, storefront order economics and the MCP tools: they read `MoneyService.read` without a `basis`. `?basis=ORDER_PLACED` still answers the old way.
- Profit and loss, its months, orders and details. `revenue` has `basis`, `assumed`, `note` and `pending`; each order has `delivery` (`DELIVERED`, `ASSUMED`, `NOT_DELIVERED`); each month has `pending`. The orders of a month add up to its lines.
- VAT collected: the same orders (`MoneyService.saleIds`).
- Products: the Products list (`GET /analytics/products/leaderboard`), products with their ads, sales from ads by product (`GET /ads/product-sales`), and the products of the returns report. Net units, revenue, product cost and profit are those of the orders Money counts in the same days (`MoneyService.courierSales`), so the two show the same net revenue. Orders, units sold and units refunded stay those of the orders placed in those days, because they answer what customers ask for. Each product and the totals have `delivery`: `countedUnits` and `notDeliveredUnits` by the day the parcel closed, `waitingUnits` by the day the order was placed, so the three need not add up to the units sold. `revenueBasis` is `DELIVERED`, and is left out without a courier. The product findings read this list.
- Customers: only delivered orders, but on the day they were placed, because the page is about when people buy.
- A closed month keeps its figures. `versions.courierProfit` says how it was counted, so it is not compared with a month of the new rules.

## Where it does not

- Sales and stock pages show what customers ordered, from Shopify. So does profit before ads on the old analytics overview (`GET /analytics/overview`). No screen shows it. The connected AI does not get it either: its daily brief takes profit from Money, and the overview says to ask Money.
- A return after delivery takes the sale out of the month it was delivered in, as a Shopify refund does. A closed month keeps its figures.
- A parcel the courier delivered in part has no final outcome, so the order stays pending.

## Verification

`tests/modules/business-performance/courier-profit.db.test.ts`: the eight combinations of ads, courier and Paymob, worked out by hand, on Money, the profit and loss, its months, its orders and the products. Not verified: the fees and states of a real Bosta account (AHM-204).
