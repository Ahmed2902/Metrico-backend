# Report snapshots (AHM-215)

A report snapshot is the finished numbers of one report for one store-local period. It never changes. A correction is a
new version that points at the one it replaces; both stay readable.

## API (`/v1/stores/:storeId/reports`, members read, owners and admins write)

| Call | What it does |
| --- | --- |
| `GET /` | Library, newest first. `type`, `includeSuperseded=true`, `limit`, `cursor`. Superseded versions are hidden by default. |
| `GET /readiness?type&from&to` | What a report would show right now: sources, sections produced, sections withheld, what is missing. Makes nothing. |
| `POST /` `{ type, from, to }` | Makes the report. 409 `REPORT_ALREADY_EXISTS` (with `reportId`) if the period already has one; 409 `REPORT_BLOCKED` if nothing can be produced. |
| `GET /:id` | The snapshot with `content`, `missing`, `sources`, `versionsInForce`, `versions[]` (every version of this period) and `isLatest`. |
| `POST /:id/corrections` `{ reason }` | A new version of the latest snapshot. 409 `REPORT_NOT_LATEST` (with `latestReportId`) for an old version. |

Types: `MONEY_SUMMARY`, `PROFIT_AND_LOSS`, `DELIVERY_SUMMARY`, `WEEKLY_BUSINESS_REVIEW`, `WEEKLY_REVIEW`, `MONTHLY_REVIEW`, `DAILY_BRIEF`, `ADS_REPORT`, `STOCK_REPORT`, `PRODUCT_REPORT`, `CUSTOMER_REPORT`, `MONTH_END_PACK`. A type is a string, so a new one needs no migration.
Periods are store-local calendar dates, completed days only, at most 366 days.

## Completeness (partial-report readiness, RPT-12)

Each section names the sources it needs. Rules, from the owner-approved matrix of 2026-11-23:

- A section whose **required** source is not connected, never synced or needs attention is **withheld** with the reason.
  It is absent from `content`, never zero.
- A **stale** required source is still produced and disclosed (`severity: DISCLOSED`). No freshness threshold has been
  decided by the owner, so none is invented here; that is an open owner decision.
- An **optional** source that is not ready is disclosed and never withholds a section.
- Courier evidence is required only by the courier outcome sections. Shopify-only sections never depend on an ad provider.
- **COMPLETE**: nothing withheld or disclosed. **PARTIAL**: something withheld or disclosed, listed in `missing`.
  **BLOCKED**: nothing can be produced; no snapshot is made.

| Type | Sections | Required sources |
| --- | --- | --- |
| `MONEY_SUMMARY` | `money`, `commerce` | Shopify |
| `PROFIT_AND_LOSS` | `profitAndLoss` (`docs/PROFIT_AND_LOSS.md`) | Shopify |
| `DELIVERY_SUMMARY` | `fulfilment`, `courierOutcomes` | Shopify; Bosta for outcomes |
| `WEEKLY_BUSINESS_REVIEW` | `money`, `commerce`, `fulfilment`, `courierOutcomes`, `dataQuality` | as above; data quality none |

| `ADS_REPORT` | `adsReport` | Shopify and at least one ad account. One that is not connected is not missed; a connected one with a problem is disclosed |
| `STOCK_REPORT` | `stockReport` | Shopify |
| `PRODUCT_REPORT` | `productReport` | Shopify |
| `CUSTOMER_REPORT` | `customerReport` | Shopify |
| `MONTH_END_PACK` | `profitAndLoss`, `monthCosts`, `owedMoney` | Shopify |

## Sheets
Every section of the last five types but `profitAndLoss` has one shape (`src/modules/reports/sheet.ts`): figures, lists and notes. The screen, the email, the PDF
and the public link each draw a sheet once, so a new report needs a builder and a line in `REPORT_TYPES`, not a new screen. `null` is Unknown; a text cell is shown as it is.
The builders (`sheet-builders.ts`) take the answers of the pages (Ads, Money, Buying plan, Stock value, Products, Customers, Costs and expenses, Who owes what) and work out nothing of their own.

- `stockReport` and `owedMoney` are of the moment the report is made, not of its period: `asOf` and the first note say so.
- `adsReport`: the linked sales of a channel are whole orders, as platforms count; the return of a campaign counts product sales only, the basis break-even is on.
- `customerReport`: without customers on the orders every count is Unknown, with the reason. In a public link the first products of fewer than 5 customers are left out.
- `monthCosts`: salaries are one line. No name, note or payee of a salary is stored in the report. Costs entered after a month was closed are here and not in the closed statement.
- `MONTH_END_PACK` follows every rule of `PROFIT_AND_LOSS` below: one whole calendar month, monthly schedules only, and `profit-and-loss` switched on.

## What the sections hold
- `money`: the profit statement of the period (`{ currency, comparison, lines, netProfit, marginPct, notes }`), the same figures as the Money page and as
  "What you kept" of a review. Reports saved before it was added do not have it.
- `commerce`: the orders placed in the period and what customers pay for them, by where they stand. That is not net sales: shipping and tax are in it.
- `comparison.complete` is false, with a `note`, when the period before is not whole or had fewer than a tenth of the orders of this one. Then nothing is compared.
- Best sellers of a review: with sales counted on delivery, units and money are both of delivered orders.

`tests/modules/demo/demo.calculations.test.ts` recounts every report and export from the stored rows, without the app's own calculations, for a store
without a courier and one with it.

## Monthly profit and loss
`PROFIT_AND_LOSS` covers one whole calendar month that is over, else 400 `REPORT_PERIOD_INVALID`. `content.profitAndLoss` is exactly the answer of
`GET .../profit-and-loss?month=` at that moment, with its `versions`. With the switch `profit-and-loss` off for the store: 409 `REPORT_BLOCKED`.
A schedule of it must be `MONTHLY`. Completeness is about sources, as for every type: a report can be COMPLETE with an Unknown net profit, for example
without product costs. The email and the PDF say that before the lines. Email, PDF and public link follow the same rules as a money summary;
a Viewer does not get the section.

## Immutability

The `ReportSnapshot` table has a trigger that rejects every UPDATE and every DELETE, except inside the privacy purge
(`SET LOCAL metrico.privacy_purge = 'on'`), which removes a store's whole chain in one statement. `versionsInForce`
records counts and newest timestamps of the cost and FX inputs at the time, so a later correction can show what changed.

## Not in this change

The existing `CommerceBrief` weekly snapshot is still served by the commerce endpoints; folding it into this library as a
report type (migrating its rows rather than duplicating them) is a follow-up.

Migration `20261225000000_report_snapshots` is written, not applied.
