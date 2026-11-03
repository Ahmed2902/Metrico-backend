# Independent server-event preparation

## Implemented boundary

`POST /v1/integrations/shopify/server-pixel/pubsub/:storeId` is a validation-only receiving boundary, disabled by default. It is mounted before global body parsing and has its own source and authenticated-store rate limits. With any of the transport/approval/store gates closed it returns 404 before body parsing, JWT key lookup, Redis or database access. It does not use merchant sessions, browser collector tokens or CORS as authentication.

When explicitly enabled for an approved pilot, the boundary verifies a Google RS256 JWT against Google's fixed cached public-key endpoint. It requires the Google issuer, exact configured HTTPS backend endpoint as audience, expected service-account subject and email, boolean `email_verified`, expiration and an issued-at time no older than one hour, with 30 seconds of clock tolerance. Caller-supplied Host, JWT key URLs and message attributes cannot choose the audience or trust source. Each configured store requires its own service account and subscription; duplicate bindings are rejected at startup.

Only after authentication does it parse the bounded 256 KiB JSON envelope. Wrapped Pub/Sub deliveries are supported; unwrapped/compressed requests are rejected. Subscription, message ID, publish time, consistent camel/snake aliases and canonical bounded base64 are checked. Publication before the bound installation or more than one minute in the future is rejected. The current active Shopify connection, exact installation timestamp and granted server-pixel scopes are rechecked. Stale installations and disconnected stores cannot proceed.

These checks establish a configured transport caller, not Shopify event semantics or advertising permission. The app does not decode the opaque data into a customer event, save it, mark it processed, provision pixels or call an ad platform. It always ends with a fixed 503 `SERVER_PIXEL_EVENT_CONTRACT_UNAVAILABLE` after successful validation. Malformed/oversized bodies, identity failures, key-source outages and database failures produce sanitized non-2xx responses; exception text and payloads do not enter error responses or application error logs. Normal request logging retains the existing authorization-header redaction.

## Operator configuration after approval

Leave these values untouched during the current Shopify review:

```dotenv
SHOPIFY_SERVER_PIXELS_APPROVED=false
SHOPIFY_SERVER_PIXEL_TRANSPORT_ENABLED=false
SHOPIFY_SERVER_PIXEL_PUBSUB_BINDINGS=[]
```

Bindings are an operator JSON array with exactly these keys:

| Key | Meaning |
| --- | --- |
| `storeId` | Allowlisted internal store UUID |
| `installedAt` | Exact current Shopify connection installation timestamp in UTC |
| `subscription` | Full `projects/PROJECT/subscriptions/SUBSCRIPTION` resource |
| `serviceAccountEmail` | Dedicated push service account email |
| `serviceAccountSubject` | Immutable numeric service account unique ID, not a display name/project number |

The OIDC audience must be the exact HTTPS backend endpoint, including store UUID. This is derived from `APP_URL`; it is never taken from the request. No service-account private key is needed by this application for verification. No cloud resources, subscriptions, IAM policies or secrets are created by this PR.

Before connecting any real source, verify topic publishing rights against Shopify's approved instructions and restrict other publishers and service-account token minting. A valid Pub/Sub push token alone does not prove that a message was originally published by Shopify. Body attributes such as `trusted`, `consent` or a shop domain are not independent proof. Review cloud IAM and tenant binding as part of the source contract.

Configure retention, retry/backoff, dead-letter handling, monitoring and a replay procedure before any approved test. Pub/Sub retries non-2xx responses only within its configured retention/dead-letter behavior. This endpoint is not an inbox and must not be connected to production while the parser is unavailable. Repeated validation requests remain unacknowledged; durable event deduplication is not claimed by this boundary. Existing conversion-delivery deduplication continues to protect the implemented receipt path.

## Read-only pilot check

Once preview access is intentionally enabled for an approved pilot, set `RECOVERY_BASE_URL` to the HTTPS backend origin, `RECOVERY_STORE_ID` to the pilot UUID and `RECOVERY_ACCESS_TOKEN` to an owner/admin access token. Optionally supply `RECOVERY_ORDER_ID`. Keep credentials in environment variables, never URLs or committed files. Then run:

```sh
npm run smoke:recovery
```

The command performs GET requests only, rejects redirects, bounds response bodies/timeouts and prints whitelisted booleans/counts/blocker codes. It does not print tokens, identifiers, raw responses or exception details. Exit 1 means configuration/API checks failed; exit 2 means reads succeeded but release validation is incomplete. It cannot return a full-blocker-ready verdict because browser/provider validation is not automated by this command. It does not enable flags or send test conversions.

## Access request to prepare

Shopify documents that `read_server_pixels` and `write_server_pixels` are approval-only. App Store listing approval, protected customer data approval and access to these server-pixel scopes must be checked separately. Do not add unapproved scopes to the current app configuration. Use the app's API access request process or Shopify Support if the server-pixel capability has no self-service request option; this PR does not send a request on the merchant's behalf.

Suggested request text:

> Metrico is a Shopify analytics and consent-aware conversion-delivery app. We are preparing an optional server-pixel integration to receive permitted checkout events through Google Cloud Pub/Sub when browser delivery is unavailable. Shopify orders remain the source of purchase amount, currency and time. We request guidance/access for read_server_pixels and write_server_pixels, the supported versioned server-event schema and Pub/Sub metadata, and the privacy/consent contract governing advertising use and withdrawals. We will keep the integration disabled until approved access, protected-field permissions and authenticated transport are verified. We do not infer marketing consent from an order, fabricate click IDs or send organic orders to ad platforms without paid evidence.

Request the authoritative contract and representative redacted fixtures for: event name/version/ID; immutable shop and order identity; event time versus publication time; marketing/analytics/sale-of-data permissions or documented purpose-filtering guarantees; privacy withdrawal/replay semantics; available genuine click identifiers; protected-field filtering; duplicate/reordered/redelivered events; install/uninstall/reinstall boundaries; IAM publisher setup; retention and delivery guarantees. A normal order webhook or Web Pixel browser fixture does not establish this server contract.

## Work still required after the source contract is available

1. Implement a versioned source parser from the approved schema, with negative fixtures for absent/denied/ambiguous permission, foreign shops/orders and old installations.
2. Persist only permitted, minimal evidence in a transactional inbox keyed by source/store/event ID. Acknowledge only after durable acceptance; handle duplicates, privacy operations, redaction, retention and lifecycle invalidation.
3. Connect that evidence to canonical Shopify orders and the existing paid-source routing, permission rechecks, stable purchase keys, matching and retry worker. Preserve exclusion of unattributed/organic purchases.
4. Verify provider test modes on actual approved accounts and normal browsing/Safari/iOS/ad-blocker/consent/reconnect scenarios. Record collection, durable acceptance, queueing, provider acknowledgement, matching and attribution separately.
5. Pilot one store in shadow mode, review the fixed-cohort reports and rollback controls, then separately release merchant onboarding after Shopify approval.

## Primary references

- https://shopify.dev/docs/api/admin-graphql/2026-07/objects/ServerPixel
- https://shopify.dev/docs/api/usage/access-scopes
- https://help.shopify.com/en/manual/promoting-marketing/pixels/app-pixels
- https://docs.cloud.google.com/pubsub/docs/authenticate-push-subscriptions
- https://docs.cloud.google.com/pubsub/docs/push

The public Shopify references establish configuration, scope and privacy boundaries. They do not supply the versioned event/consent contract needed to implement this app's independent ingestion parser.
