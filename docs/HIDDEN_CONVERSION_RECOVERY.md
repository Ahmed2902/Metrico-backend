# Hidden conversion recovery rollout

This PR adds a disabled, store-allowlisted recovery upgrade and operator diagnostics. It does not change the merchant frontend, app scopes, Shopify pixel configuration, billing plans or deployment settings. Do not activate it during the current Shopify review.

## Implemented

- A captured, consented paid visit can already be linked to an imported order using the existing signed cart receipt. The new matching path re-fetches that order's cart token and `_metrico_touch` attribute from Shopify, verifies the receipt signature, store, cart digest, expiry, exact source event and installation generation, then reads only approved matching fields.
- The alternative is considered only when the ordinary browser checkout token is unavailable, the recovery flag and store allowlist both permit it, protected matching is approved and a worker permission callback exists. Consent and entitlement checks run again after proof validation and before protected access. Receipt possession is not consent.
- The ordinary checkout-token path is unchanged when recovery is off. Paid-source routing, canonical purchase values, stable event keys, deduplication, retries, shadow mode and provider validation retain their existing boundaries.
- Owner/admin-only, subscription-protected and rate-limited preview endpoints explain candidate eligibility, paid routing, destination availability, recorded delivery results and matching-field coverage. They never label API acceptance as actual platform matching or attribution.
- A setup preflight checks existing Shopify scopes, pixel installation and destination configuration. An optional approved server-pixel status query is read-only. It does not create a pixel, change transport subscriptions or request scopes.
- A hidden reconciliation report compares one fixed Shopify order cohort with its current-installation purchase queue records. It distinguishes distinct orders from per-destination records, API acceptance from matching, and missing queue records from proven tracking loss. It performs no provider calls or writes.
- A separately disabled Google Pub/Sub receiving boundary authenticates push identity before parsing potential customer data. Exact store/subscription/service-account/installation bindings, signed token claims, request limits and sanitized failure handling are implemented. It never acknowledges or forwards an unsupported event. See `SERVER_PIXEL_TRANSPORT.md` for its deliberately limited contract.
- `npm run smoke:recovery` reads the hidden readiness, reconciliation and optional order-preview APIs and prints a sanitized pilot checklist. It never changes configuration or sends events. API reads cannot mark real-browser/provider validation complete.

## Deliberately blocked dependency: complete browser blocking

The receipt upgrade still requires an earlier permitted storefront event. An order with no qualifying event remains excluded from marketing delivery. The backend must not infer advertising consent or a paid interaction from an order's existence.

A real independent Shopify server-event ingest path is **not implemented by this PR**. The authenticated Pub/Sub receiving boundary is implemented, but the approved Shopify event/consent parser, transactional inbox/deduplication and integration with delivery still require the verified source contract. Activation also requires Shopify approval, installed scopes and correctly configured cloud IAM. Publicly documented server-pixel configuration is not enough to invent that contract. The preflight always reports `ingestionReady: false` and `APPROVED_TRANSPORT_AND_EVENT_CONTRACT_REQUIRED`, even when Shopify reports a connected server pixel. A validated transport request receives a fixed 503 `SERVER_PIXEL_EVENT_CONTRACT_UNAVAILABLE`; it is never treated as advertising permission.

Do not forward transactional order webhooks as if they independently authorized marketing data sharing. Do not change the public collector to accept a caller-supplied `server` or `trusted` marker. No fingerprinting, synthetic click IDs, automatic campaign changes or guaranteed tracking/ROAS claims are introduced.

## Defaults and review freeze

All new settings default off/empty:

```dotenv
CONVERSION_RECOVERY_V2_ENABLED=false
CONVERSION_RECOVERY_PREVIEW_ENABLED=false
CONVERSION_RECOVERY_STORE_IDS=
SHOPIFY_SERVER_PIXELS_APPROVED=false
SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED=false
SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS=[]
```

The existing `CONVERSION_DELIVERY_ENABLED` and `SHOPIFY_ENHANCED_MATCHING_APPROVED` controls are unchanged. The new code does not turn either one on. The scope string and Shopify extension configuration are unchanged. No frontend PR is necessary: all preparation can be tested through backend APIs and local tests.

## Post-approval operator sequence

1. Confirm the exact approved product release, protected customer fields and platform permissions. Add only the pilot store UUID to `CONVERSION_RECOVERY_STORE_IDS`.
2. Enable only `CONVERSION_RECOVERY_PREVIEW_ENABLED` first. Keep V2 recovery off and the pilot destinations in their existing `SHADOW` mode while inspecting eligibility and queue behavior. These previews do not send events.
3. As an owner/admin with an active subscription, call:
   - `GET /v1/stores/:storeId/conversion-delivery/recovery-preview/readiness`
   - `GET /v1/stores/:storeId/conversion-delivery/recovery-preview/orders/:orderId`
   - `GET /v1/stores/:storeId/conversion-delivery/recovery-preview/reconciliation`
4. Reuse the existing destination connection-test and isolated development-store purchase-test endpoints to verify credentials and provider responses. Supply secrets only through the existing encrypted credential flow, never in URLs or logs. Do not turn off a merchant's other tracker without a reviewed deduplication/overlap plan.
5. Once matching approval and permissions are confirmed, enable `CONVERSION_RECOVERY_V2_ENABLED` for that allowlisted pilot. Test normal browsing and a failed final purchase request with the earlier permitted cart receipt intact. Observe the same event key and one logical purchase per destination.
6. Test withdrawal between capture and send, declined permission, expired receipts, reinstall generation changes, transient provider failures, forged/foreign proof and organic visits. Those cases must remain blocked or correctly retried; absence of evidence is not evidence of an ad blocker.
7. Keep complete-blocker recovery unavailable until the independent transport and contract are implemented and tested with approved Shopify access. Only then change product claims or expose relevant merchant onboarding controls in a separate frontend release.

Rollback: set `CONVERSION_RECOVERY_V2_ENABLED=false` and `CONVERSION_RECOVERY_PREVIEW_ENABLED=false`, or remove a store from the allowlist. Existing destination pause controls remain authoritative. Receipt expiry and permission checks are repeated, so a queued record does not establish a perpetual right to send.

For transport rollback, set `SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED=false` and pause/revert the cloud push subscription to pull. This PR never acknowledges unsupported messages. Pub/Sub retries are bounded by cloud retention/dead-letter configuration; a non-2xx response is not an indefinite storage guarantee. Do not connect production traffic while the event contract is unavailable.

## Measuring readiness

Measure eligible Shopify purchases, candidates found, queued events, platform-accepted events, missing matching fields, rejected events, duplicates and delivery delay separately. Compare only the same order cohort and accounting definitions. An API acceptance response proves neither successful customer matching nor ad attribution; the preview marks those as `NOT_VERIFIED`.

The reconciliation endpoint defaults to the last 24 hours. Optional ISO timestamps `from` and `to` select a half-open interval `[from, to)`, no longer than seven days and within the last 30 days. The cohort uses `processedAt` (falling back to `shopifyCreatedAt`) and includes only non-test orders from the current active installation. Reads share a repeatable-read database snapshot. At most 500 orders are selected, ordered by newest `shopifyCreatedAt` and then ID. `truncated: true` means every count refers to that sample, not the whole store. Inactive connections return `connected: false` and an empty cohort.

`commerceRulesEligible` evaluates commerce rules without asserting consent, linkage or paid routing. Recorded cart/checkout links are not proof of current permission. Each provider reports distinct orders with/without a queue record and with an accepted request, plus delivery-record statuses, reason counts, matching-field coverage and average event-to-acceptance delay. Current-generation records for disabled destinations remain visible for audit. Multiple destinations can create multiple records per order; coverage uses prepared records as its denominator. Shadow records are separate from accepted/skipped records. Only non-test `PURCHASE` records for the selected orders and exact installation generation are counted. No raw errors, customer values, identifiers, hashes, order IDs or provider request IDs are returned. Use the per-order preview to investigate current eligibility; this aggregate report does not claim to identify ad blockers or actual platform attribution.

Local regression coverage includes real isolated PostgreSQL queries through PGlite: earlier-visit recovery without a final browser event/session row, one logical queued purchase, declined/withdrawn permission, organic routing, foreign-store and reinstall rejection, and shadow mode. Unit tests additionally verify canonical signed receipt proof, protected-access sequencing, malformed/expired/foreign proof, disabled defaults and sanitized preflight outputs. No paid campaigns, customer stores, live conversion requests or production database writes are needed by these tests.

## Platform references

- https://shopify.dev/docs/api/admin-graphql/2026-07/objects/ServerPixel
- https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/pubSubServerPixelUpdate
- https://shopify.dev/docs/api/usage/access-scopes
- https://help.shopify.com/en/manual/promoting-marketing/pixels/app-pixels
