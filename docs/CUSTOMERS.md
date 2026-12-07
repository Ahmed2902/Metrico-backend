# Customers: new vs returning, cohorts and lifetime value (AHM-187, 05.1)

`CustomersService.read(storeId, query)` returns customer numbers for a store, computed live from orders. The REST route and the MCP tool arrive with AHM-188; this is the data layer they both read.

## What it returns

- **Period metrics** for the range and the previous range of the same length: orders, guest orders, new / returning / unknown orders and customers, repeat rate, orders per customer, net revenue for new, returning and total, average order value for new and returning, and mean days to a second order.
- **Cohorts**: customers grouped by the month of their first order, for the last 12 months. Each cohort has one row per month after the first order (0 to 12) with retention, and the cumulative net revenue and contribution, in total and per customer (lifetime value so far). A month that has not started has `reached: false` and `null` values, not 0; the current month is marked `complete: false`.
- **Breakdowns** by first-touch channel and by first product: how many customers started there, their repeat rate and their lifetime value.
- **Identity**: how many orders carry a customer, how many are guests, and a state `CAPTURED`, `PARTIAL` or `NOT_CAPTURED`.
- **Data quality** notes and the **courier mode** (`NO_COURIER` or `COURIER_CONNECTED_OUTCOMES_PENDING`).

## Rules that keep it honest

- **New or returning** comes from Shopify's own order count for the customer on each order (`customerOrderIndex`, 1 is a first order). An order with no count is Unknown. We never guess it from our own, possibly partial, history.
- **A cohort needs a verified first order.** A customer is in a cohort only when we hold their order with index 1. A customer whose first order is older than the synced history, or whose count is missing, is left out and the number is reported (`COHORT_FIRST_ORDER_UNVERIFIED`).
- **A missing number is `null`.** A sum is an `amount` only when every order in it is known. Otherwise `amount` is null, the state is `PARTIAL` or `UNKNOWN`, and `knownAmount` adds what is known, with `coverage` saying how many.
- **Revenue is net revenue** (after discounts and refunds, ex-tax), the same as the Money screen. **Contribution** is net revenue plus shipping charged, less product cost, shipping cost, payment fees and other costs. It stops before ads and return loss because those cannot be pinned to one customer. An order's contribution is `null` when any of its inputs is missing, so a missing cost never makes a customer look more valuable.
- **Timing is assumed at order creation**, in the store's timezone. With a courier connected the numbers do not change yet: courier-confirmed outcomes arrive with project 08, and a refused cash-on-delivery order still counts as a purchase. Both courier modes are tested.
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
- The first product is the order's largest line.
- Lifetime value is observed so far, not predicted.

Tests: `tests/modules/customers/` (fixture maths, database service, privacy, redaction, capture, `orderValues`).
