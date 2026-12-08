# Large-history load test (AHM-229)

What happens to the API when one store has two years of history: 200,000 orders, 400,000 order lines, about 307,000 daily ad
rows, 100,000 courier shipments and 300,000 tracking events (1.2 GB). All data is invented.

## What this test is, and is not

- **Is:** a synthetic store, the API run locally against it, and every endpoint a merchant opens first, timed one request at a time and then five at once.
- **Is not:** a test on staging or Supabase. Postgres 16 and the API ran in the same container, with no network between them, no connection pooler and no other traffic. Supabase will be slower per query and has its own limits (connections, CPU, storage); **none of that was measured here**.
- **Import time was not measured.** An import needs a real Shopify store. The only write-side number is the trigger cost below.
- One run, four requests per endpoint. Treat differences under about 20% or under 20 ms as noise.

## How to repeat it

```bash
createdb loadtest && DATABASE_URL=postgresql://localhost/loadtest npx prisma migrate deploy
# needs a superuser: it switches triggers off for the seed transaction (about 30 seconds)
psql loadtest -v orders=200000 -v shipments=100000 -v days=730 -f scripts/load-test/seed-large-store.sql   # prints STORE_ID and USER_ID

# start the API against it with the same JWT_* settings, then mint a token and run the benchmark
ACCESS_TOKEN=$(npx tsx scripts/load-test/mint-token.ts <USER_ID> <STORE_ID>)
STORE_ID=<STORE_ID> ACCESS_TOKEN=$ACCESS_TOKEN node scripts/load-test/benchmark.mjs
```

The seed store is named "Load test store" with a `loadtest-` domain, so it is easy to find and delete. Never run it against a real database.

## Results

Median (p50) milliseconds per request, before and after the fixes below. "Cold" is the first request after the API started.
Endpoints that cache (analytics) show their cold time in the last column.

| Endpoint | Before p50 | After p50 | After cold | KB |
|---|---|---|---|---|
| Business performance, 30 days | 2,733 | 735 | 916 | 11 |
| Business performance, 365 days | **500 error** | 5,189 | 5,478 | 142 |
| Money in & out, 30 days | 7,751 | 2,848 | 2,992 | 114 |
| Customers | 8,416 | 2,946 | 2,989 | 49 |
| Daily performance, 365 days | 7,157 | 1,678 | 1,769 | 164 |
| Setup status | 1,116 | 1,032 | 1,091 | 2 |
| Report, 30 days | 349 | 316 | 409 | 4 |
| Product leaderboard, 30 days | 330 | 353 | 346 | 45 |
| Delivery overview, 30 days | 108 | 126 | 161 | 2 |
| Shipment health | 83 | 98 | 99 | 2 |
| Dashboard, 30 days | 6 | 7 | 144 | 19 |
| Analytics overview, products, customers, advertising, campaigns, inventory | 3–5 | 3–6 | 3–17 | 0–44 |
| Advisor feed, sync health, audit history, team members | 2–6 | 2–4 | 4–9 | 0–1 |

Five requests at once across all 24 endpoints: p50 427 ms → 136 ms, p95 18.5 s → 10.2 s.

## What was found and fixed

1. **Business performance failed with a 500 for a year of history.** `BusinessPerformanceRepository.orders` read every order in the window in one query with refunds and shipments attached. Prisma sends every order id back for the related rows, and with about 100,000 orders in the window it overflowed the stack. Fixed by reading in pages of 2,000 (`business-performance.repository.ts`, test `business-performance.paging.db.test.ts`). The test checks that paging returns every order once and in order; it does not reproduce the overflow, which needs about 100,000 orders.
2. **Most of the time was spent building date formatters, not in the database.** For one 30-day business performance request the database spent about 290 ms of 3.3 s. A CPU profile showed `partsAt` in `src/lib/store-dates.ts` taking about 1.4 s per request, because it built a new `Intl.DateTimeFormat` for every order date. It now keeps one formatter per time zone. This function is used by money, customers, costs, analytics and findings, so every endpoint that converts order dates got faster (business performance 30 days 2.7 s → 0.7 s, daily performance 7.2 s → 1.7 s).

## What is still slow, in order

- **Customers, Money in & out (about 2.9 s) and Setup status (about 1.0 s).** Customers and Money in & out load per-order costs, line economics and returns for up to 20,000 orders (`MAX_ORDERS` in `returns.service.ts`); Setup status reads the cost coverage of up to 50,000 orders (`MAX_ORDERS_FOR_COVERAGE` in `cost.service.ts`). All of it is computed in application code. The database is not the limit; the work is per-order resolution in Node. A store with more orders than the cap in the window gets a `truncated` flag, so the numbers stay honest but cover fewer orders. The real fix is to compute these in SQL or keep a daily rollup; not done here.
- **Business performance for 365 days (about 5.2 s)** reads about 100,000 orders. A daily rollup table would take this to milliseconds.
- **Under five concurrent requests the slowest still take about 10 s**, because these heavy reads share one Node process. They are all on the list above.
- **Report (0.3 s) and product leaderboard (0.35 s)** are acceptable but not cached.

## Write side: the commerce triggers

Every insert or update of an order, order line, refund, product, variant, location or inventory row fires a `commerce_*_dirty` trigger that updates the store's `CommerceEvaluation` row (`20261018120000_commerce_intelligence`). Measured in the same database:

| Orders inserted in one transaction | With triggers | Without |
|---|---|---|
| 500 | 79 ms | 36 ms |
| 2,000 | 282 ms | 73 ms |
| 8,000 | 1,405 ms | 236 ms |

That is roughly 0.17 ms per order, about six times slower than the bare insert. Order lines were worse: 40,000 lines took 30 seconds with the trigger on, because it also looks up the parent order for each line. The seed turns triggers off for that reason. Whether the real importer is affected depends on its batch size and commit pattern, which this test did not exercise. If imports of large stores turn out slow, a statement-level trigger or one "evaluation is stale" write per import page is the place to look.

## Not covered

Supabase limits and pooler behaviour; a real Shopify import and its rate limits; the worker processes (sync, retention, alerts); the browser (rendering 49 KB customer tables or 164 KB daily series); stores larger than 200,000 orders.
