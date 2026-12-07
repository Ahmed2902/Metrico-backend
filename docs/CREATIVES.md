# Top creatives of the week and fatigue signals (AHM-190, 06.1)

Shows which ads are working in the last completed week and which are wearing out. Rules only: Metrico does not draft ad copy (the merchant's AI does, using this evidence) and makes **no write call to any ad platform**.

## API

`GET /v1/stores/:storeId/creatives/top` (session, store member, active subscription).

| Query | Meaning |
| --- | --- |
| `weeksAgo` | 0 (default) is the most recent completed Sunday-to-Saturday week in the store timezone. Up to 12. |
| `provider` | `META`, `TIKTOK` or `GOOGLE_ADS`. Default: every ad channel the plan allows. |
| `limit` | 1 to 25. Default 10. |

MCP: `metrico_get_top_creatives` (read-only), same query, same parsing, same numbers. The `draft_ad_variants` prompt now includes the top five ads of the chosen platform so the draft can learn from what works.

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

## Creative analysis (AHM-242)

Fatigue is one symptom. The analysis read answers the questions a merchant asks about each creative: does the hook work, do people keep watching, do they click, do clicks reach the cart.

- `GET /v1/stores/:storeId/creatives/analysis` — `days` (1–90, default 14), or `from` and `to` together, `provider`, `mediaType` (`VIDEO` | `IMAGE`), `limit` (1–100, default 25, biggest spend first).
- `GET /v1/stores/:storeId/creatives/analysis/:adId` — the same item for one ad (`CREATIVE_ANALYSIS_NOT_FOUND` when the ad has too little delivery or is not in the store).
- MCP: `metrico_get_creative_analysis` (read-only; `adId` for one ad). Same numbers as REST.

Every item carries: delivery, click rate, **video** (hook, hold, 25/50/75/95/100 retention, average watch time where reported, the stage where most viewers leave), **funnel** (impressions → clicks → landing views → add to cart → checkout → purchases, each `null` when the platform does not report it), platform-reported results, change against the previous period, and a **diagnosis**.

### Definitions (per platform, as reported)

| | Hook rate | Hold rate |
|---|---|---|
| Meta | 3-second plays ÷ impressions | ThruPlays ÷ 3-second plays |
| TikTok | 2-second views ÷ impressions | 6-second views ÷ 2-second views |
| Google Ads (Beta) | Unknown (Google has no 3-second view count) | Unknown |

The `definitions` on each item state this in words so the UI never has to hard-code it.

### Diagnosis

Each ad is compared with the **account's own median** for the same platform and media type, never an outside benchmark. Flags (`WEAK_HOOK`, watched but not clicking, clicks not reaching the cart, strong across the funnel) carry the numbers behind them. The diagnosis state is `READY`, `NEEDS_PEERS` (fewer than 3 comparable ads) or `INSUFFICIENT_SAMPLE` (under 1,000 impressions, 100 video plays, or 100 clicks for landing-page rates). Thresholds are exported as `ANALYSIS_THRESHOLDS`.

Missing numbers are `null`, never 0. Results are labelled platform-reported and are not mixed with Shopify numbers. Observed behaviour, not a cause.

Google Ads video (AHM-243) is read for ads and campaigns that run video: `plays` is Google's video views (30 seconds, or the whole video if shorter, or an interaction), `viewRate` is views ÷ impressions, and `retention` / `completionRate` are the share of **impressions** that reached 25, 50, 75 and 100 percent (`retentionBase: "IMPRESSIONS"`; Meta and TikTok use `"PLAYS"`). The drop from impressions to the first quarter is not called a drop-off. A row that returns all zeros is treated as no video, never as a measurement.
