# Billing plans and entitlements

Two plans, both charged through Shopify App Pricing. Prices and flags live in one place:
`src/modules/billing/billing.catalog.ts`. Updated 2026-12-10 (Ahmed).

| | Essentials | Pro |
| --- | ---: | ---: |
| Price | **$34.99 USD** every 30 days | **$49.99 USD** every 30 days |
| Trial | 14 days | 14 days |
| For | Most stores: the full product for one store | Bigger brands: more people, more depth |

## What each plan includes

| Feature | Essentials | Pro | Enforced by |
| --- | :---: | :---: | --- |
| Money statement, stock and restock, fill-costs, tracking fixes, storefront funnel | Yes | Yes | active subscription |
| Ads: campaign-level spend, ROAS, decisions (CUT, SCALE, HOLD), outcome checks | Yes | Yes | active subscription |
| Every connected ad channel (Meta, TikTok, Google Ads) | Yes | Yes | `maxAdChannels: null` |
| Server-side conversions to every configured provider | Yes | Yes | `serverSideConversions` |
| Read-only MCP | Yes | Yes | `READ_ONLY_MCP` |
| Visitor journeys | Yes | Yes | `VISITOR_JOURNEYS` |
| Advanced attribution | Yes | Yes | `ADVANCED_ATTRIBUTION` |
| Weekly briefs, session explorer | Yes | Yes | catalog flags |
| Top recommendations | 10 | 50 | `recommendationLimit` |
| Team seats (Owner + members + pending invitations) | 3 | 10 | `maxSeats` |
| Ad-level reads, creatives, ad exposure, Product × Ads | No | Yes | `PRODUCT_ADS` (`productAds`) |
| Cross-channel findings | No | Yes | `CROSS_CHANNEL_INTELLIGENCE` (`crossChannelIntelligence`) |

Routes behind `PRODUCT_ADS`: analytics `/ads`, `/creatives`, `/ad-exposure`, `/product-ads`, `/tiktok-monitor`,
`/advertising/unified/ads`, `/advertising/unified/creatives`; Meta and TikTok `/ads`; the Ads module's `GET /ads/ads` and
`GET /ads/ads/:id`; and the MCP tool `metrico_get_ads` with `view=ads`. The Ads module's overview, campaigns, groups, trend
and regions are open to every plan.

Before 2026-12-10 Essentials was commerce-only: ad spend, ROAS and every paid-media section were removed from its
analytics responses, and Meta/TikTok campaign reads needed Pro. That response filtering is gone. Ad spend, ROAS and
contribution after ads are shown on both plans.

`maxAdChannels` and the channel-selection flow (`PATCH /billing/ad-provider`, `essentialsAdProvider`) still exist for a
future plan with a channel limit. Neither plan has one, so the selection endpoint answers
`409 PLAN_CHANNEL_SELECTION_NOT_REQUIRED`.

Viewers see nothing money-related on either plan (`viewMoney`, see TEAM_MEMBERS.md).

## Trial

Shopify's hosted trial keeps the features of the plan the merchant picked. The pre-launch internal trial (Shopify App
Pricing off) grants Pro features for 14 days.

## Changing plan

Shopify's hosted pricing page handles creating, upgrading, downgrading and cancelling. Metrico never creates a charge.

1. Shopify sends `app_subscriptions/update`. The webhook only identifies the store; Metrico re-reads the subscription
   from the Partner API, checks plan handle, price, currency and billing period against the catalog, and writes the
   result. A Partner API outage retries the delivery. An invalid contract has already revoked access, so it is not retried.
2. Without the webhook, the verification cache (`SHOPIFY_BILLING_VERIFY_TTL_SECONDS`) and the daily reconciliation catch
   the change later.

A price that does not match the catalog fails closed (`SHOPIFY_PLAN_CONFIGURATION_MISMATCH`). Change the Shopify plan and
the catalog together.

## Downgrade (AHM-85)

Nothing is deleted. Pro to Essentials stops ad-level, creative, Product × Ads and cross-channel reads, and lowers the
recommendation limit to 10. People above 3 seats are disabled (`SEAT_LIMIT`) when the Owner chooses who stays with
`POST /team/seats`; nobody is signed out for being over the limit, only new invitations are blocked.

## Not built yet

Public API, WhatsApp or unlimited scheduled reports, multi-store accounts, EGP pricing (the contract check requires USD).
Pro's difference from Essentials today is seats, recommendation limit, ad-level reads and cross-channel findings.

## Owner steps

1. In the Shopify Partner dashboard set Essentials to 34.99 USD and Pro to 49.99 USD, every 30 days, 14-day trial.
2. Add `app_subscriptions/update` to the app's webhook topics (V1_PRODUCTION_ROLLOUT_RUNBOOK.md).
3. A test store subscribed at the old prices (49.99 and 84.99) fails the contract check until it re-approves its plan.
