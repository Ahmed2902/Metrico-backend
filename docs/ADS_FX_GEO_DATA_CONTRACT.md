# Advertising, FX and regional data contract (AHM-92)

Summary of the contract. Rule IDs ADS-01..16, FX-01..06 and GEO-01..06 keep the exact wording in the Linear Stable Rule IDs index; this file does not restate or change them.

## Advertising

- Every metric carries provider, account, native entity level, account currency, source/report date, provider timezone, unit, attribution/report-time meaning, correction behavior and availability state.
- Availability states: Implemented, Unsupported, Unavailable, Partial history, Stale, Incomplete.
- Provider conversions and value are never Shopify orders or revenue.
- TikTok's `total_complete_payment_rate` counts as the monetary conversion value only when it matches TikTok's own ROAS times the spend of the same row. Otherwise `conversionValue` stays null.
- Meta's requested `action_report_time` is not the same as the effective mixed action timing; impression-dated off-Meta purchases are not guaranteed.
- Google Ads asset groups stay a distinct native level, not flattened into Meta/TikTok levels.
- Amounts are stored in their source-account currency. Totals of the store (Money, Profit and loss, the Ads overview, board and trend) convert ad spend when they are read, at the rate of the spend day (`src/modules/advertising/read/ad-currency.ts`). Different currencies are summed only through `src/modules/fx/fx-rates.ts` `sumInCurrency`.
- User-facing days use the store IANA timezone. Provider timezone is kept as provenance. Daily syncs run at 03:00 store-local (`intelligence.dates.ts`).

## FX (FX-01..FX-06)

- Source: Frankfurter v2 daily blended reference rates.
- Rate identity: source, base, quote, provider `rateDate`, publication time, fetch time, version, full-precision decimal string.
- Weekend or public holiday: carry forward the last rate, keep its original `rateDate`, quality `STALE_CARRIED_FORWARD`.
- Missing weekday or unsupported pair: `UNAVAILABLE`. No silent carry-forward, no guessed rate.
- A correction is a new version. Earlier versions are kept, and `asOf` reproduces a past calculation.
- Historical restatement is a separate, explicit, audited action (not implemented here).
- Cross-currency values stay unavailable when any required rate is unavailable.

## Geography (GEO-01..GEO-06)

- Store raw location evidence next to normalized country, admin region, city and postal level, with source, normalization version and confidence.
- Ambiguous or partial addresses stay Unknown or Partial. Nothing is invented.
- Hierarchy is per country; Egyptian and international addresses are both supported.
- Courier geography is used only where an enabled courier has verified address evidence.
- Normalization never changes Shopify revenue or order-source semantics.

## Consumers

AHM-29 attribution corrections, AHM-30 FX (`src/modules/fx/fx-rates.ts`), AHM-31 geography, AHM-32 product spend, AHM-34 provider gaps, AHM-16 canonical financial facts and AHM-10 migration strategy must use these definitions and not redefine attribution, currency or geography.

## Not in this change

FX ingestion, persistence, the scheduled refresh and the restatement audit trail need database tables. They are blocked by the no-migrations rule.
