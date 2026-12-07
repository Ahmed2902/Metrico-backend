# Top creatives of the week and fatigue signals (AHM-190, 06.1)

Shows which ads are working in the last completed week and which are wearing out. Rules only: Metrico does not draft ad copy (the merchant's AI does, using this evidence) and makes **no write call to any ad platform**.

## API

`GET /v1/stores/:storeId/creatives/top` (session, store member, active subscription).

| Query | Meaning |
| --- | --- |
| `weeksAgo` | 0 (default) is the most recent completed Sunday-to-Saturday week in the store timezone. Up to 12. |
| `provider` | `META`, `TIKTOK` or `GOOGLE_ADS`. Default: every ad channel the plan allows. |
| `limit` | 1 to 25. Default 10. |

MCP: `stride_get_top_creatives` (read-only), same query, same parsing, same numbers. The `draft_ad_variants` prompt now includes the top five ads of the chosen platform so the draft can learn from what works.

The response has `range`, `comparison` (the week before), `basis` (plain-language rules and the fatigue thresholds), `state`, `items`, `ranked`, `mixedBasis` and `excluded`. `state` is `OK`, `NO_RESULTS`, `NO_AD_ACCOUNT`, or `BLOCKED` (the plan needs an ad channel chosen first: `blocked` carries the code, and the list is not an empty list).

Each item: rank, ad id, provider, name, status, format, campaign, creative (title, body, call to action, image and thumbnail URL, whether it has a video), spend, impressions, clicks, CTR, frequency, `result`, and `fatigue`.

## Ranking basis (on every item)

- `SHOPIFY_LAST_TOUCH_PURCHASES`: Metrico's first-party Pixel saw this ad as the last touch before a Shopify purchase. Used whenever the ad has first-party attribution in the week. A count of 0 is a real result.
- `PROVIDER_REPORTED_PURCHASES`: the platform's own purchase count, labelled "not Shopify truth". Used for every other ad.
- An ad whose platform reports no purchases and that has no first-party attribution has no result. It is left out and counted in `excluded.withoutResult`. An ad under 500 impressions is left out and counted in `excluded.belowImpressions`.

Only Meta ads have exact first-party attribution to an ad today, so TikTok and Google ads are always on the platform basis. Platforms count differently from Shopify, so when both bases appear `mixedBasis` is true and the screen should say so. Ranking order: purchases, then lower cost per purchase, then spend.

## Fatigue thresholds

One pure function (`creativeFatigueSignals`) is used by the `creative_fatigue_symptoms` finding and by this read, so they cannot disagree. All must hold against the previous period:

| Check | Threshold |
| --- | --- |
| Impressions in each period | at least 2,000 |
| Share of the account's paid spend in the current period | at least 2%, and spend above zero in both periods |
| Frequency | up 20% or more |
| Click-through rate | down 20% or more |
| Efficiency | cost per purchase up 15% or more, **or** ROAS down 20% or more |

The result is `SIGNALS`, `NONE`, or `UNKNOWN` with a reason (`NOT_ENOUGH_IMPRESSIONS`, `LOW_SPEND`, `NO_FREQUENCY`). A provider that reports no frequency (Google Ads) is always `UNKNOWN`; a missing frequency is never read as 0. Fatigue is a set of symptoms, not a prediction.

Before this change the finding needed only 1,000 impressions and no spend gate. Findings for very small creatives will stop appearing.

## Notes for the frontend

Home and Ads can use `items` directly. Show `result.basisLabel` next to the purchase count. Show fatigue as a tag only for `SIGNALS`; for `UNKNOWN` show nothing or the reason on demand.
