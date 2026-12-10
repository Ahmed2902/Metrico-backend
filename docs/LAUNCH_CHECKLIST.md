# Launch checklist (AHM-231)

The final gate before going live. Each line says what proves it and who must confirm it. Nothing here is marked done without evidence; lines that need a live account or a person say so.

Status words: **Verified** (a test or CI run proves it), **Verified in code** (read from the source, no automated test), **Owner** (only Ahmed can do or confirm it), **Open** (not done).

## 1. No sample data on real stores

| Line | Status | Evidence |
| --- | --- | --- |
| No screen reads demo data for a real store | Verified | Frontend guard spec `real-data-no-preview.spec.ts` (frontend #246) fails if a Preview badge or sample table shows on a real store. |
| Demo data is read-only and isolated | Verified | `docs/DEMO_DATA_MODE.md`; `tests/modules/demo/demo.integration.test.ts` checks mutation rejection and absence of billing and delivery rows. |

## 2. Both courier modes, end to end (demo data)

Owner decision 2026-12-08: end-to-end runs use demo data for now; live Bosta stays untested until a Bosta test account exists (AHM-204).

| Line | Status | Evidence |
| --- | --- | --- |
| No-courier store: ad decisions, stock x ads, creatives, margins | Verified | `tests/modules/demo/demo.decisions.test.ts`, scenario `no-courier`. |
| Courier store: parcels, fees, returns, courier-confirmed revenue | Verified | Same file, scenario `courier`; `docs/DEMO_DATA_MODE.md`. |
| Same ad decisions in both modes | Verified | Same file asserts both scenarios. |
| Live Bosta | Open (blocked) | AHM-204, waiting for Bosta approval and a test account. |

## 3. Cross-screen numbers

Home reads the Money statement for revenue, orders and ad spend, so Home equals Money by construction.

| Line | Status | Evidence |
| --- | --- | --- |
| Money ad spend = Ads ad spend, same period | Verified | `demo.decisions.test.ts`, "gives one number per period across Money, Ads and Products", both scenarios. |
| Money net revenue = Products net product revenue, same period | Verified | Same test; also `tests/modules/costs/order-line-economics.db.test.ts` on a database. |
| Product margin is revenue less product cost before ads, Unknown when any cost is missing | Verified | `docs/PRODUCT_PROFIT.md`; `product-contribution.test.ts`; demo margin spread test. |

## 4. Roles and money

| Line | Status | Evidence |
| --- | --- | --- |
| A viewer sees nothing money-related, including through sorting and the AI client | Verified | `tests/modules/stores/money-access.test.ts` (scrub, 403 on a margin sort, MCP refusal). |
| A new invitation that does not fit the seat limit is refused with `SEAT_LIMIT_REACHED` | Verified | `tests/modules/team/team.db.test.ts`. |
| A store over its seat limit still lets existing members sign in | Verified in code | The limit is enforced only when inviting (`src/modules/team/team.service.ts`); `overLimit` is reported, never used to refuse access. No dedicated test. |

## 5. Billing

| Line | Status | Evidence |
| --- | --- | --- |
| Plans Essentials 34.99 USD and Pro 49.99 USD, 14-day trial, entitlements | Verified | `docs/BILLING_PLANS.md`; `plan-entitlements.test.ts`; `billing.shopify-app-pricing.test.ts`. |
| Plan change and cancellation reach the store | Verified | `app_subscriptions/update` handler tests; `billing-reconciliation.service.test.ts`. |
| The two Shopify plans are set to 34.99 and 49.99 in the Partner Dashboard | Owner | The backend checks plan prices exactly; a mismatch refuses access. |
| The `app_subscriptions/update` webhook topic is added in the Partner Dashboard | Owner | Without it, plan changes wait for the reconciliation job. |
| Real accept, decline, upgrade, downgrade and reinstall on a development store | Owner | `docs/SHOPIFY_APP_STORE_REVIEW.md` (1.2.2, 1.2.3). |

## 6. Shopify App Store

The requirement-by-requirement review is `docs/SHOPIFY_APP_STORE_REVIEW.md` (dated 2026-10-04, 21 likely passing, 13 needs review). Listing copy and reviewer notes: frontend `docs/SHOPIFY_APP_STORE_LISTING.md` and `docs/SHOPIFY_REVIEWER_INSTRUCTIONS.template.md`.

| Line | Status | Evidence |
| --- | --- | --- |
| Privacy (compliance) webhooks verified by HMAC and processed | Verified in code | `src/modules/shopify/webhook/shopify-webhook.service.ts`, `src/modules/shopify/privacy/`. A live delivery from Shopify is still to be seen: Owner. |
| Protected customer data approval | Owner | `docs/CUSTOMERS.md` owner steps. |
| Listing copy, screenshots, screencast, support and emergency contacts, privacy policy URL | Owner | Listing docs now name Meta Ads, TikTok Ads and Google Ads (Beta); the Partner form text, screencast and reviewer instructions still need the owner to update and record them. |
| Reviewer credentials and instructions | Owner | Template exists; needs real values. |
| Real install, token exchange and embedded behaviour inside Shopify | Owner | Review items 1.1.1, 2.2.3, 2.3.x. |
| Decide which ad channels are live at launch (Meta manual Tester beta, TikTok, Google Ads Beta) | Owner | Locked rule: no Meta role-invitation writes. |

## 7. Delivery pipeline

| Line | Status | Evidence |
| --- | --- | --- |
| Merging to main builds and deploys both apps | Verified | Backend and frontend workflows; deploy job verifies the new revision is healthy. |
| Failed deploy can be re-run | Verified (backend) | Backend passes the attempt number to the deploy job. The frontend workflow still needs the same fix; re-run by dispatching `container-images.yml`. |
| Local verify and release without GitHub Actions | Verified (unit) | `docs/LOCAL_RELEASE.md`; `scripts/local-release.test.mjs`. Not run against real Docker or Azure. |
| Repositories are public: secret scan | Verified | Full-history scan of both repositories found no tokens or keys (2026-12-10). Turn the repositories private again before real merchants if desired; Actions minutes then apply. |

## 8. Linear

| Line | Status | Evidence |
| --- | --- | --- |
| Projects 01 to 10 completed | Verified | Linear project status. |
| Open: AHM-269 payment gateways, AHM-247 screen gaps, AHM-204 Bosta access | Open | See each issue. |
| Later (not launch blockers): AHM-270, AHM-271, AHM-240, AHM-172, AHM-232 | Deferred | Project "Later after launch". |

## Sign-off

Acceptance needs Ahmed's sign-off in a comment on AHM-231. Browser tests on desktop and mobile run in the frontend `verify` job on every pull request.
