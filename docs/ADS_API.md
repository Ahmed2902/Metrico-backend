# Ads read APIs (AHM-194)

Read-only. Every route is under `/v1/stores/:storeId/ads` and needs a session, store membership and an active subscription. The same service backs the MCP tool `metrico_get_ads`, so the API and the connected AI return the same numbers.

| Route | MCP `view` | What it returns |
| --- | --- | --- |
| `GET /overview` | `overview` | Spend by channel, platform-reported results next to Shopify orders the pixel credits to the channel, per-platform data quality |
| `GET /campaigns`, `GET /campaigns/:id` | `campaigns` (+ `id`) | Campaign list or one campaign, with the channel label on each item |
| `GET /groups`, `GET /groups/:id` | `groups` (+ `id`) | Ad groups (Meta ad sets, TikTok ad groups, Google ad groups) and Google asset groups, same shape. `entity.metadata.groupKind` is `AD_SET`, `AD_GROUP` or `ASSET_GROUP`; asset groups (Performance Max) have no per-ad level |
| `GET /ads`, `GET /ads/:id` | `ads` (+ `id`) | Ad list or one ad, same shape |
| `GET /trend` | `trend` | Daily spend, impressions, clicks, CTR, CPC, CPM, conversions, conversion value, cost per conversion and ROAS for each connected channel in one shape; Google also by campaign type |
| `GET /funds` | `funds` | Days of ad spend each account has left (AHM-298) |
| `GET /regions` | `regions` | Orders and order value by region, delivery outcomes where a courier is connected |

Range: `days` (1 to 365, default 30, ending today in the store's timezone) or `from` and `to` together (`YYYY-MM-DD`). Lists also take `provider` (`ALL`, `META`, `TIKTOK`, `GOOGLE_ADS`), `page`, `limit`, `search`, `campaignId`. `contractVersion` is `"1"`.

## Rules the numbers follow

- **Spend is the Money line.** `overview` reads daily spend and builds it with `buildMoneyStatement`, the builder the Money screen uses. A channel's `spend.amount` here equals that channel's line in Money, and `spend.matchesMoneyLine` says so. A channel the plan will not let us read leaves spend Unknown (`state: BLOCKED` at the top), never zero.
- **Two kinds of result, labelled apart.** `providerReported` is what the platform says (its own purchases, value and ROAS: not Shopify truth, can overlap across platforms). `shopify` is Shopify orders whose last non-direct visit the Metrico pixel linked to the channel (AHM-193 attribution evidence). They are never added together.
- **Thin evidence shows as thin.** `shopify.state` is `UNKNOWN` when no order in the period has attribution evidence, `PARTIAL` when only some do, `KNOWN` when all do. `firstParty.coverage` is the share of genuine orders with evidence. Orders placed before evidence existed have none and are not credited to any channel.
- **Google Ads is always "Google Ads (Beta)".** Every channel and every list item carries `displayLabel`, `label` and `beta`.
- **Currency.** Spend and sales value of an account in another currency count at the exchange rate of the day they are for; a weekend uses the last rate before it. A day whose rate is not out yet is not counted yet (the channel is known up to the day before); any other day without a rate is Unknown, never added at a guessed rate. Campaign, ad group, ad and creative lists stay in the account's own currency. Advice converts each campaign's spend the same way and speaks of a week of spend, not of the budget, which is set in the account's currency; with a day that has no rate yet nothing is advised. `dataQuality.fx.state` is `SAME_CURRENCY`, `CONVERTED` (with the item `AD_SPEND_CONVERTED`), `NOT_CONVERTED` (no rate), `UNKNOWN_CURRENCY` or `NO_ACCOUNT`.
- **Freshness.** `dataQuality.freshness` is `FRESH`, `STALE` (no sync for 48 hours) or `NO_DATA`. `capabilityGaps` lists the metrics a platform cannot give and why.

## Days of spend left (AHM-298)

`GET /funds` takes no range. `state` is `OK`, `BLOCKED` or `NO_AD_ACCOUNT`; `warningDays` comes from the Brain goal `adFundsWarningDays` (default 2). Each account has `status`, `limitedBy`, `remaining`, `averageDailySpend` (last 7 full days ÷ 7), `daysLeft`, `asOf` and `reason`, in the ad account's own currency.

- Meta: account spending limit minus the amount used. Meta's `balance` is the bill due, and no documented field gives a prepaid balance, so an account with no limit is `UNKNOWN`.
- TikTok: the documented total account balance, which can include vouchers. A balance of 0 is `UNKNOWN`, because an invoiced account also reports 0.
- Google Ads (Beta): not read, `UNKNOWN`.
- `UNKNOWN` also when the last sync is over 36 hours old. It is never 0 and raises no finding. `LOW` and `REACHED` raise the Advisor finding `ads_account_funds_low`.

## Trend and Google Ads parity (AHM-243)

`GET /trend` takes the range and `provider` (`ALL` default). Each channel has `totals` (null when nothing is in the store currency), `daysWithData`, `daysInOtherCurrency` and a `days` array covering every date in the range. A day with no synced row is `{ date, hasData: false }` with no figures, never zeros. `conversions`, `conversionValue`, `costPerConversion` and `roas` are `null` when the platform reported no conversions for the period: they are the platform's own counting (`reportedBy: "PLATFORM"`), never Shopify orders. `googleCampaignTypes` splits Google by campaign type (Search, Shopping, Performance Max, Video...), biggest spend first. `unavailable.device` is `UNKNOWN`: no platform's delivery is split by device yet, and it is never guessed. `state` is `OK`, `BLOCKED` (plan needs an ad channel chosen) or `NO_AD_ACCOUNT`.

Google Ads video is read for ads and campaigns that run video (views, view rate, quartiles per impression). It appears in the creative analysis, not in `/trend`. Google does not give a 3-second hook, frequency or per-conversion-action breakdown; those stay Unknown with the reason in `dataQuality.capabilityGaps`.

## Break-even (AHM-249)

Every item of the campaign, ad group and ad lists carries `breakEven` (or `null` when it could not be read, never a failure of the list):

- `breakEven`: `{ roas, cpa, marginRatio, state, coveredSpendShare, neverBreaksEven, productsUsed, missing[], basis }`. `marginRatio` is contribution before ads per 1 of product net revenue: the linked products' margin (net revenue minus product cost, from the canonical per-line economics) minus the store's other variable costs (shipping, payment fees, return loss, other costs, net of shipping charged) taken from the Money statement of the same 90 days. `roas` is `1 / marginRatio`. `cpa` is average order revenue × `marginRatio`, in the store currency. It is `null`, never 0, when anything it needs is Unknown, and `missing[]` says what (`PRODUCT_COST_MISSING`, `NO_MAPPED_PRODUCTS`, `UNMAPPED_SPEND`, `VARIABLE_COSTS_MISSING`, `FEW_ORDERS`, ...). `neverBreaksEven` is true when the margin is zero or negative.
- Only merchant-confirmed or confidence 0.8+ product links count. `coveredSpendShare` is the share of the entity's spend on ads with such a link: 90%+ can be KNOWN, 50% to 90% is PARTIAL, below 50% is Unknown.
- `attributed`: what the Metrico pixel credits to this entity (current attribution evidence, paid winning touch): `orders`, `roas` (product net revenue ÷ spend, the basis break-even is on), `orderValueRoas` (order totals ÷ spend, the basis platforms report on), the platform's `providerRoas`, and `roasGap` between the two. `state` is `UNKNOWN`, with no zero, when the pixel credited no order to any paid ad in the window.
- `roasVsBreakEven`: Metrico ROAS ÷ break-even ROAS − 1. Negative means the entity loses money before fixed costs.

## Regions

- Orders and order value per Egyptian governorate from the order's matched region. An order with no region, or a key that is not a known governorate, is in `unknownRegion`; it is never guessed into a governorate. Cancelled and test orders are left out.
- Spend by region is **Unknown** (`spend.state: UNKNOWN`). No connected ad platform gives Metrico a region breakdown yet, and spend is never spread across regions by a guess.
- `courier.mode`:
  - `NO_COURIER`: each region's `delivery` is `{ state: "NEEDS_COURIER", message: "Connect a courier to see this." }` and revenue is `ASSUMED_AT_ORDER_CREATION`.
  - `COURIER_CONNECTED`: `delivery` has shipments, delivered, returned and failed counts from forward shipments (cancelled and replaced shipments excluded). An order that is on its way back as a parcel of its own counts as returned, not as failed. Rates (`deliveryRate`, `returnRate`, `failedRate`) are shown only with at least 10 finished shipments in the region; below that they are `null` and `lowSample` is `true`, with the counts still shown.
- Order counts and values are the same in both modes.
- No address, name, phone or email is read or returned. Only region names.

## Plan limits

Campaign and ad lists go through the same scope check as the rest of paid media, so a plan limited to one ad channel only sees that channel and a request for another is refused. Nothing in these routes writes.
