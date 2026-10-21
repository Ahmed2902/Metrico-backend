# Reporting release

## Data path

Windsor's scheduled destination → `public.windsor_meta_ads` in the existing
Supabase PostgreSQL database → authenticated Metrico reporting APIs. Windsor
owns reporting fetches and writes. Metrico only manages merchant authorization
and reads destination rows through each store's verified account binding.
The application report importer, worker and manual import/scheduling endpoints
are removed. Follow WINDSOR_META_SETUP.md for destination fields and settings.

## Removed

The Make integration, its scenarios/blueprints/client, HTTP and merchant-login
experiments, generic import-key webhook experiment, manual token/checkout test
endpoints, reviewer Testing screen and scenario lab are removed. The separate
native Meta/TikTok reporting integrations and Shopify/privacy webhooks remain.
Old disabled copies under `legacy/` are removed; Git history retains them.

## Conversion delivery

`release-policy.ts` locks conversion delivery off independently of environment
variables. Providers, provisioning, enqueueing, dispatch and browser instructions
respect this lock. Delivery workers and setup/test HTTP endpoints are removed.
Billing reports no server-side conversion capability. Retained conversion
algorithms are covered by isolated automated tests that explicitly mock the lock;
release-policy tests use the actual lock and verify no sends or database claims.

The deployment migration disables existing destinations, marks pending/retrying/
processing deliveries SKIPPED with CAPI_DISABLED, clears retired transport
credentials and revokes old import keys. Delivered history and imported reports
are preserved. Historical tables remain mapped in Prisma to prevent accidental
data loss and migration drift; no runtime transport code accesses them.

Storefront analytics, UTMs, consented click/browser identifiers, cart attributes,
Shopify order association and first-party attribution remain independent of
conversion delivery. No conversion events are sent to ad platforms.

## Deploy and verify

1. Deploy backend and apply its migration, then deploy the frontend.
2. Keep the backend-only WINDSOR_API_KEY. Retired MAKE_* environment values can
   be deleted from Azure; they are no longer read.
3. Connections should contain one Meta card powered by Windsor, Shopify,
   Metrico Pixel and TikTok, without a separate Windsor card or import controls.
4. Authorize a merchant account and select it. Configure the destination after
   backend deployment. Saved reports remain store-scoped; viewing them causes
   no Windsor reporting requests or application report writes.
5. Verify `/app/testing`, `/app/make-meta` and the scenario lab return 404, and
   old conversion setup/test API requests cannot queue or send events.
6. Visit the storefront with a UTM link and verify the observed source in
   attribution. Shopify orders, refunds, margins and inventory remain available.

Rolling back this release does not automatically reactivate old destinations or
restore discarded transport credentials. Reactivation requires a deliberate
future release and reconnection.
