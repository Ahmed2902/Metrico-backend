# Customers: new vs returning, cohorts and lifetime value (AHM-187, AHM-188)

`CustomersService.read(storeId, query)` returns customer numbers for a store, computed live from orders. The REST route, the MCP tool and the Advisor findings (AHM-188, below) all read it, so they cannot disagree.

## What it returns

- **Period metrics** for the range and the previous range of the same length: orders, guest orders, new / returning / unknown orders and customers, repeat rate, orders per customer, net revenue for new, returning and total, average order value for new and returning, and mean days to a second order.
- **Cohorts**: customers grouped by the month of their first order, for the last 12 months. Each cohort has one row per month after the first order (0 to 12) with retention, and the cumulative net revenue and contribution, in total and per customer (lifetime value so far). A month that has not started has `reached: false` and `null` values, not 0; the current month is marked `complete: false`.
- **Breakdowns** by first-touch channel and by first product: how many customers started there, their repeat rate and their lifetime value.
- **Identity**: how many orders carry a customer, how many are guests, and a state `CAPTURED`, `PARTIAL` or `NOT_CAPTURED`.
- **Data quality** notes and the **courier mode** (`NO_COURIER`, `COURIER_CONFIRMED`, or `COURIER_CONNECTED_OUTCOMES_PENDING` with the store switched off).

## Rules that keep it honest

- **New or returning** comes from Shopify's own order count for the customer on each order (`customerOrderIndex`, 1 is a first order). An order with no count is Unknown. We never guess it from our own, possibly partial, history.
- **A cohort needs a verified first order.** A customer is in a cohort only when we hold their order with index 1. A customer whose first order is older than the synced history, or whose count is missing, is left out and the number is reported (`COHORT_FIRST_ORDER_UNVERIFIED`).
- **A missing number is `null`.** A sum is an `amount` only when every order in it is known. Otherwise `amount` is null, the state is `PARTIAL` or `UNKNOWN`, and `knownAmount` adds what is known, with `coverage` saying how many.
- **Revenue is net revenue** (after discounts and refunds, ex-tax), the same as the Money screen. **Contribution** is net revenue plus shipping charged, less product cost, shipping cost, payment fees and other costs. It stops before ads and return loss because those cannot be pinned to one customer. An order's contribution is `null` when any of its inputs is missing, so a missing cost never makes a customer look more valuable.
- **Timing is the day the order was placed**, in the store's timezone. Without a courier the sale is assumed. With one only delivered orders count: refused, returned and undelivered ones are left out and counted in Data quality (docs/COURIER_PROFIT.md).
- Cancelled orders and orders in another currency are left out and counted.

## Privacy

- A customer is a **store-scoped sha256 hash** of the Shopify customer id (`Order.customerKey`). Only the id is requested from Shopify: no name, email, phone or address. The schema drops any other field, and the customer object is kept out of the stored raw JSON.
- The hash is different in every store, so customers cannot be joined across stores.
- **No response carries a key**, a name, an email or a phone. Tests check the output text.
- `customers/redact` deletes the customer's orders, so they are gone from every aggregate on the next read. Nothing is cached. `shop/redact` deletes the store's orders the same way. A test redacts two orders and re-reads.

## Turning it on (the owner does this)

Shopify keeps the `customer` object behind the **`read_customers` scope and protected customer data approval**. Until both are in place nothing here is collected.

1. Request the `read_customers` scope and protected customer data access in the Shopify Partner dashboard, then re-authorise stores.
2. Set `SHOPIFY_ORDER_CUSTOMER_SYNC=true`. It is off by default, so a default sync never asks for the field.
3. **Re-sync order history** to backfill keys. Orders synced before the flag was on have no key; they show as guests (`CUSTOMER_ID_PARTIAL`) until re-synced. A sync that did not ask for the field never erases an existing key.

If Shopify denies the field for a shop (`Access denied for customer field`), the sync retries the same query without it, as it does for the region fields, and the screen shows `CUSTOMER_ID_NOT_CAPTURED`.

## Limits

- One read covers at most 20,000 orders (the Money statement's limit) across the period, the comparison period and the 12 cohort months. A longer window is flagged `ORDERS_TRUNCATED`.
- Channel is the first stored visit's UTM source. Orders without one are `Not attributed`.
- The first product is the order's largest line. With the store's `order-discount-net` switch on it is the largest after all discounts ([ORDER_DISCOUNTS.md](ORDER_DISCOUNTS.md)). When a line that cannot be read could be the largest, the customer is in one group with `key: null`, `label: "First product not known"` and `reason: "UNREADABLE_LINES"`. That is not `No product`, which is an order without products. Findings never recommend the group and leave it out of both sides of a comparison; the finding then says how many customers that is (`FIRST_PRODUCT_NOT_KNOWN`).
- Lifetime value is observed so far, not predicted.

Tests: `tests/modules/customers/` (fixture maths, database service, privacy, redaction, capture, `orderValues`).

## REST API (AHM-188)

`GET /v1/stores/:storeId/customers`. Needs a session, store membership and an active subscription.

| Query | Meaning |
| --- | --- |
| `days` | 1 to 365 completed store-local days ending today. Default 30. |
| `from`, `to` | `YYYY-MM-DD` in the store timezone. Give both or neither. |
| `compare` | `true` (default) or `false`. The previous period of the same length. |
| `compareWith` | `previous` (default) or `year`: the same dates last year (`docs/MONEY_IN_OUT.md`). |

The response has the sections listed above: `period`, `previous`, `cohorts`, `breakdowns`, `identity`, `courier`, `basis` and `dataQuality`. The frontend should show a "customer identity is not collected yet" state when `identity.state` is `NOT_CAPTURED`, and a notice when it is `PARTIAL`.

## MCP (AHM-188)

`metrico_get_customers` (read-only) calls the same service with the same query parsing, so it returns the same numbers as the route.

- `view`: `overview` (default), `cohorts`, or `breakdown` (also needs `breakdown`: `channel` or `firstProduct`).
- `days`, `from`, `to`, `compare` as for the route.

The `customers` surface of `stride_get_commerce` now returns the same overview as `metrico_get_customers`. The older order-classification read (`/analytics/customers`) still exists for the app and is unchanged; it is not what MCP clients see.

## Advisor findings (AHM-188)

Four rules in the Advisor, area `CUSTOMERS`, from the same read over the last 90 days against the 90 before. They run in the daily findings generation and after a sync, registered at worker start-up like the Money findings. A store whose customer identity is `NOT_CAPTURED` raises nothing. Money impact is Unknown for all of them.

| Rule | Fires when | Silent when |
| --- | --- | --- |
| `customers_repeat_rate_dropping` | The repeat rate fell by 5 points or more **and** 15% or more against the previous period. | Either period has under 30 customers, or either rate is unknown. |
| `customers_channel_ltv_better` | A first-order channel's customers have spent 1.5 times or more per customer than the customer-weighted rest. | The group has under 15 customers, its value is not fully known, there is no other group, or it is `Not attributed`. |
| `customers_product_ltv_better` | The same, by first product. | The same, and `No product`. |
| `customers_cohort_retaining_worse` | The newest cohort (20 or more customers) retained 20% or more, and 3 points or more, worse than the mean of the three cohorts before it, at the latest month (1 to 3) it has fully lived through. | Fewer than four cohorts of 20 customers, or a month not yet complete. |

Lifetime value in the two LTV rules is observed so far, not predicted, and the draft carries the limitation `LTV_OBSERVED_NOT_PREDICTED`. With a courier connected and `courier-profit` switched off each draft also carries `COURIER_OUTCOMES_PENDING`.

## By acquiring campaign (AHM-261)

`GET /v1/stores/:storeId/customers/campaigns` (money capability) and `customersService.campaignRetention(storeId)` return repeat behaviour for the customers each paid campaign won, beside the store's own. Setup is the same as above: nothing is returned until `SHOPIFY_ORDER_CUSTOMER_SYNC=true`, the `read_customers` scope and protected customer data approval are in place and order history is re-synced; before that the state is `NOT_CAPTURED` and no campaign line is shown.

- A customer is tied to a campaign by the winning touch of Metrico's first-party attribution on their verified first order (`OrderAttributionEvidence`, paid, current version). Instagram is Meta. Organic and unattributed first orders belong to no campaign but count in the store baseline.
- Repeat rate and contribution per customer are read at 30, 60 and 90 days after the first order, only over customers whose first order is at least that old. A campaign needs 30 such customers and the store 100 before a rate is shown.
- `ltvAdjusted` adds the cost of winning a customer and a payback time. It sits beside break-even on ad decisions and changes nothing in them. See docs/ADVISOR_FEED.md.
- Privacy is unchanged: aggregates only. The result carries no customer key, name, email or order id (tested).

