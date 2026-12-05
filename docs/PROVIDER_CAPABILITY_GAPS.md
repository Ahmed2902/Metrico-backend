# Provider capability gaps: Google Ads and TikTok (AHM-131, AHM-132, AHM-34)

Evidence: static comparison of the AHM-7 audit (backend main `1aca974`) against current runtime code.
No live provider calls were made. Rule: a gap is only implemented when the official API documents
the field and the AHM-92 contract needs it; otherwise it stays explicitly unavailable.

## Google Ads (AHM-131)

| Item (AHM-7)                                                   | Runtime evidence                                                                                                                                                    | Disposition                                                                                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 365-day initial, 35-day refresh, 30-day chunks, 100-page bound | `google-ads.service.ts` chunking; `google-ads-api.service.ts` `MAX_SEARCH_PAGES`                                                                                    | Kept unchanged. Bound is an application guard, not a Google limit.                                                                       |
| Customer currency and timezone as provenance                   | `customer.currency_code` / `customer.time_zone` stored on the customer                                                                                              | Kept. No change.                                                                                                                         |
| Asset-group hierarchy differs from Meta/TikTok                 | Separate `ASSET_GROUP` metrics level and `asset_group` queries; not mapped onto ad groups                                                                           | Kept provider-native. Not flattened into a universal group.                                                                              |
| Conversion metrics                                             | `metrics.conversions`, `conversions_value`, `cost_per_conversion`, `conversions_value_per_cost` requested at every level; `all_conversions*` at campaign level only | Kept as Google-reported values. Never renamed Shopify revenue.                                                                           |
| Conversion-action segmentation (`segments.conversion_action`)  | Not requested                                                                                                                                                       | Unavailable. Not required by AHM-92; adding it multiplies rows and budget use. Documented limitation, not synthesized from other fields. |
| Shared provider-read budget                                    | Google search had no admission or byte metering                                                                                                                     | **Code change**: PR #227 admits and meters every Google Ads search page and Shopify Admin request through the shared usage budget.       |
| 03:00 store-local schedule                                     | Owned by the shared timezone/schedule work (AHM-87, PR #213)                                                                                                        | Not Google-specific; no change here.                                                                                                     |

No other Google code gap remains against AHM-92, so no further feature is added (AC 10).

## TikTok (AHM-132)

| Item (AHM-7)                                  | Runtime evidence                                                                                      | Disposition                                                                             |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 35-day default, 28-day chunks, 250-page bound | `tiktok-insights.service.ts` `dateChunks`; `tiktok-api.service.ts`                                    | Kept. Chunk is within TikTok's documented 30-day daily-report range.                    |
| Advertiser currency/timezone provenance       | Stored on the advertiser                                                                              | Kept.                                                                                   |
| Monetary conversion value                     | Only `total_complete_payment_rate` (a rate) and `complete_payment_roas` are requested                 | Canonical `conversionValue` stays null with reason; a rate is never converted to money. |
| Creative fields                               | `tiktok-ads.service.ts` maps `video_id`, `image_ids`, `ad_text`, `call_to_action`, `landing_page_url` | Missing values stay null/unavailable; nothing derived from unrelated fields.            |
| Shared provider-read budget                   | Wired to `tiktok-api.service.ts` in PR #222                                                           | Done.                                                                                   |

No further TikTok code gap is evidenced, so none is manufactured (AC 10).

## Parent (AHM-34)

Both children are resolved by disposition plus the shared-budget change in PR #227. No false
Google/TikTok/Meta parity is introduced.

## Capability flags (AHM-170)

Every gap above is a machine-readable flag in `src/modules/advertising-store/support/provider-metric-support.ts`,
exposed as `capabilities().metrics` on each provider. An unsupported metric is Unknown ("Not
available from <provider>"), never 0. Advisor rules skip providers that lack a metric they need.

| Metric                      | Meta | TikTok | Google Ads | Gap it encodes                                                                      |
| --------------------------- | ---- | ------ | ---------- | ----------------------------------------------------------------------------------- |
| `frequency`                 | yes  | yes    | **no**     | Not requested from Google. Creative fatigue (frequency plus CTR) does not run.      |
| `reach`                     | no   | no     | no         | Period reach cannot be summed across days or entities. Already `UNAVAILABLE_REACH`. |
| `videoRetention`            | yes  | **no** | **no**     | Retention analysis is built for Meta only.                                          |
| `conversionValue`           | yes  | **no** | yes        | TikTok reports a rate and ROAS but no monetary value; a rate is never converted.    |
| `conversionActionBreakdown` | yes  | yes    | **no**     | `segments.conversion_action` is not requested (row multiplication, budget).         |
| `assetLevelDelivery`        | yes  | yes    | **no**     | Google asset-level delivery is not synced; asset groups stay provider-native.       |

Behaviour that follows from a flag:

- Data quality lists one `METRIC_UNAVAILABLE` warning per unsupported metric of each selected
  provider. It is a static capability note, so it never lowers evidence confidence.
- Frequency averages divide by the impressions of rows that report a frequency
  (`frequencyImpressions`), so a provider without frequency cannot pull a blended value toward 0.
  With no reporting rows the value is null.
- `creativeFatigueRule` returns no finding when frequency is null in either window.
