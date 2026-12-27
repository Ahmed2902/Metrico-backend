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
- Customers: only delivered orders, but on the day they were placed, because the page is about when people buy.
- A closed month keeps its figures. `versions.courierProfit` says how it was counted, so it is not compared with a month of the new rules.

## Where it does not

- Products, sales and stock pages show what customers ordered, from Shopify. Product profit there still has the sale of a refused order.
- A return after delivery takes the sale out of the month it was delivered in, as a Shopify refund does. A closed month keeps its figures.
- A parcel the courier delivered in part has no final outcome, so the order stays pending.

## Verification

`tests/modules/business-performance/courier-profit.db.test.ts`: the eight combinations of ads, courier and Paymob, worked out by hand, on Money, the profit and loss, its months and its orders. Not verified: the fees and states of a real Bosta account (AHM-204).
