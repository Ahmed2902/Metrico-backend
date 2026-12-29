# Exports: CSV, Excel and PDF (AHM-217)

All under `/v1/stores/:storeId/exports`, any member, active subscription, 30 downloads per person per hour.

| Request | File |
| --- | --- |
| `GET /orders?format=csv` or `xlsx` | Every order matching the filters. |
| `GET /products?format=csv` or `xlsx` | Every product matching the filters. |
| `GET /expenses?format=csv` or `xlsx` | Every expense matching the filters of `GET /costs/expenses`, without notes or who is paid. Needs `viewMoney` and the store flag `expenses`. |
| `GET /reports/:reportId` | PDF of a stored report snapshot (any report type, any version). |

`format` defaults to `csv`.

## Tables

- **Same filters as the list.** Send the filters the list endpoint takes (`/shopify/orders`: `q`, `financialStatus`, `fulfillmentStatus`,
  `sourceName`, `isTest`, `from`, `to`; `/shopify/products`: `q`, `status`, `vendor`). `page` and `limit` are ignored: the file holds every
  matching row, not the visible page.
- **Row count.** The header `X-Export-Total` is the number of rows in the file, which equals `total` from the list API for the same filters.
  A test checks this across several pages.
- **Streamed CSV.** CSV is written page by page, so a large export does not sit in memory. Excel is built whole.
- **Cap.** One file holds at most 50,000 rows. A bigger result returns 413 `EXPORT_TOO_LARGE` with the count; narrow the filters. A file is never silently cut short.
- **Values.** A missing value is the text `Unknown`, never 0. A column where blank is meaningful (cancel reason, cancelled date, discount codes) says so
  in its definition and writes an empty cell. Booleans are `Yes`/`No`. Money and counts are numbers in Excel.
  Money is rounded to the cent in the expenses, lost-and-stuck and profit-and-loss files; a cost shared between units has more decimals than anyone pays.
- **Demo.** With demo data the files hold the demo store and their names start with `demo-`.
- **Dates** are text in the store's time zone (`2026-03-03 12:00`), and the file name uses the store's local date. They cannot shift in a spreadsheet.
- **Safety.** Text that starts with `=`, `+`, `-` or `@` is prefixed with an apostrophe in CSV so a spreadsheet does not run it as a formula.
  CSV starts with a UTF-8 byte order mark so Excel reads Arabic correctly.
- **No customer personal data.** The column lists in `export.datasets.ts` are an allow-list; no dataset has a customer name, email, phone or address.
  A test fails if a column header looks like one.

Response headers: `Content-Disposition` (file name), `X-Export-Total`. Both are exposed to the browser (CORS).

## Report PDF

Built from the stored snapshot only, never recomputed, so the PDF always matches what the screen showed. The cover shows the title, period and
time zone, completeness (Complete / Partial), version and correction reason, courier mode, creation time, each source with its state and last success,
and what is missing or withheld with the reason. Each section follows with its values in words; a missing value reads `Unknown`; long lists are
capped at 25 with a note saying how many were left out. A superseded version can still be downloaded and says so.
The PDF uses built-in Helvetica, so Latin text only: anything else prints as `?` rather than disappearing.

## Not included yet

- Exports for the shipments and inventory tables (add a dataset in `export.datasets.ts` and `export.service.ts`; the framework is dataset-driven).
- A branded logo on the cover (needs the owner's asset).
