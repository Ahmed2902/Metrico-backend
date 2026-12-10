# Runbooks (AHM-229)

Written from the code and the existing deployment documents. Where a step depends on an account setting this repository cannot show (Azure, Supabase, Sentry), it says so and points to the document that covers it. **Not yet reviewed by the owner.**

Contents: [Sync alert emails](#sync-alert-emails) · [Sync repair](#sync-repair) · [Re-import](#re-import) · [Reauthorisation: Shopify, Meta, TikTok, Google Ads, Bosta](#reauthorisation) · [Migration rollback](#migration-rollback) · [Incident response](#incident-response)

## Sync alert emails

Each day the maintenance sweep (`retention` in `src/workers.ts`) checks every store that has a live connection and emails Owners and Admins about what is wrong. `OPERATOR_ALERT_EMAIL` (optional) gets a copy that names the store and its `*.myshopify.com` domain. Needs `RESEND_API_KEY` and `RESEND_FROM`.

| Condition | Means | Source of truth |
| --- | --- | --- |
| `STALE` | Connection is ACTIVE and its last successful sync was more than 26 hours ago | `syncHealth` in `usage-budget.policy.ts` |
| `BUDGET_PAUSED` | The platform reached its daily data limit; syncing resumes when the day resets | `INTEGRATION_DAILY_CAP_BYTES` |
| `REAUTH_REQUIRED` | The connection needs the merchant to reconnect it (Shopify, Meta, TikTok, Bosta) | `status = REAUTH_REQUIRED` |
| `IMPORT_FAILED` | The last import that finished for the connection failed | latest finished `SyncRun` |

Rules: one email per store, platform and condition per UTC day (`SyncAlertNotice`, unique on those and the day). A store gets one email listing everything new that day. A connection that has never synced is not alerted. A disconnected or uninstalled one is not alerted. A connection that needs reconnecting is not also reported as stale. If nobody could be emailed, the day's notice is taken back so the next run tries again. One run sends at most 500 emails.

**An alert you do not expect:** look up the store's `GET /v1/stores/:storeId/sync-health` (Owner or Admin token) and follow [Sync repair](#sync-repair). **No alert you do expect:** check `RESEND_API_KEY`, then `SyncAlertNotice` for that store and day (a row means it was sent or is claimed), then that the worker is running ([Incident response](#incident-response)).

## Sync repair

1. **See the state.** `GET /v1/stores/:storeId/sync-health` lists each connection with `connectionStatus`, `freshness`, `lastSuccessAt`, `bytesToday` and `alerts`. The `SyncRun` table holds each attempt (`status`, `lastError`, `startedAt`, `finishedAt`).
2. **Decide the cause.**
   - `connectionStatus = REAUTH_REQUIRED`: the merchant must reconnect. See [Reauthorisation](#reauthorisation). Retrying a sync cannot fix it.
   - `BUDGET_PAUSED`: wait. Queued work resumes by itself when the day resets (`budgetPauseResumeAt`). Do not raise the cap to push a backlog through.
   - `STALE` or `IMPORT_FAILED` with an ACTIVE connection: the worker is not draining, or the provider is failing. Check the worker first (step 3), then `SyncRun.lastError`.
3. **Check the worker.** There must be exactly one worker process. `node scripts/check-worker-health.mjs` exits non-zero when its health file (`/tmp/metrico-worker-health.json`, or `WORKER_HEALTH_FILE`) is unhealthy or older than 90 seconds. Restart the worker revision if it is not healthy. See `docs/PROCESS_TOPOLOGY.md`.
4. **Ask for a sync.** An Owner or Admin can start one (all `POST`, under `/v1/stores/:storeId/integrations`): `shopify/sync`, `meta/sync`, `meta/insights/sync`, `tiktok/sync`, `tiktok/insights/sync`, `google-ads/sync`, `bosta/sync`. A request is queued and processed by the worker; it returns before the data has arrived.
5. **Verify.** `sync-health` shows `freshness: FRESH`, a new `lastSuccessAt`, and `alerts: []`. The next daily run sends no email for it.

Never fix a stale connection by editing `lastSyncedAt` or `status` by hand: that hides the problem and the alert, and the data is still missing.

## Re-import

Use when a store's history is missing or wrong, not for a connection that is only behind.

- **Shopify orders.** `POST /v1/stores/:storeId/integrations/shopify/orders/backfill` starts an order history import and returns `202` with a `syncRunId`. Poll `GET …/shopify/orders/backfill/:syncRunId` until it finishes. It is budgeted like any sync, so a large store may pause at the daily limit and continue the next day.
- **Meta and TikTok ad numbers.** `POST …/meta/insights/sync` and `POST …/tiktok/insights/sync`.
- **Courier shipments.** `POST …/bosta/sync` re-reads open shipments. Shipments and their events are kept when a courier is disconnected, so a reconnect does not need a re-import.
- **Derived numbers** (findings, rollups) are rebuilt by the worker after a sync (findings also run nightly at 03:00 store time); they need no separate re-import.

Before a large re-import: confirm no `BUDGET_PAUSED` alert is open, tell the merchant it can take hours for a large store, and do not run two re-imports for one store at once. Afterwards compare order counts with Shopify Admin for a fixed date range, and check that currency and timezone on the store are unchanged.

Not verified here: whether a re-import of a customer that Shopify asked to redact (`customers/redact`) brings their data back. Test that on a disposable store before the first large re-import after a redaction request.

## Reauthorisation

The merchant does this, from Metrico, signed in as an Owner or Admin. The steps for support are to tell them where, confirm it worked, and confirm the alert stops. After reconnecting, the connection returns to `ACTIVE` and the next sync runs by itself (or ask for one, [Sync repair](#sync-repair) step 4).

| Platform | What marks it | What the merchant does | Notes |
| --- | --- | --- | --- |
| Shopify | `SHOPIFY_REAUTH_REQUIRED`, connection `REAUTH_REQUIRED` | Open Metrico from Shopify Admin again, which asks Shopify for a fresh access token. If that does not clear it, or the app was removed, install it again. | An uninstall webhook marks the connection `UNINSTALLED` and erases its token; data stays until `shop/redact` (see `docs/AUDIT_AND_RETENTION.md`). |
| Meta | `META_REAUTH_REQUIRED`, connection `REAUTH_REQUIRED` (token expired or revoked) | Connections → Meta → reconnect (starts `POST …/meta/install`, returns the Meta authorisation URL), then choose the accounts again if asked. | Reconnecting as a different Meta user resets the chosen assets. |
| TikTok | `TIKTOK_REAUTH_REQUIRED`, connection `REAUTH_REQUIRED` | Connections → TikTok → reconnect (`POST …/tiktok/install`). | |
| Google Ads | No automatic `REAUTH_REQUIRED` flag: a dead token shows as `IMPORT_FAILED` or `STALE` | Connections → Google Ads → reconnect (`POST …/google-ads/install`). | Needs the `adwords` scope and at least one accessible customer, or the reconnect is refused. |
| Bosta | Connection `REAUTH_REQUIRED` with last error "Bosta no longer accepts the API key" | Connections → Bosta → connect again with a new API key (`POST …/bosta/connect`). | Webhooks keep working while the key is dead (they never use it), so shipment events continue; only the 6-hourly re-read of open shipments stops. See `docs/BOSTA_CONNECTION.md`. |

If a reconnect succeeds but the alert comes back the next day, read `SyncRun.lastError` for that connection: the token is fine and the problem is elsewhere (permissions on the ad account, a closed account).

## Migration rollback

Migrations run automatically on deploy after a merge, and a failed migration prevents the new backend from starting (`docs/AZURE_AUTO_DEPLOY.md`). Prisma has no down migrations and the deploy does not roll back automatically. Every migration here is meant to be additive and compatible with the previous release, so the usual rollback is the application, not the schema.

1. **Stop further releases.** Set the repository variable `AZURE_AUTO_DEPLOY_ENABLED` to `false`. Stop a deploy job already running from **Actions**; the variable does not cancel it.
2. **Application bad, schema fine** (the usual case): activate the previous revision (Azure **Revisions and replicas**, or the previous release digests for the compose deployment: `docker compose --env-file previous.release.env -f compose.prod.yaml up -d --wait`). Do not re-run the old migration image.
3. **A migration failed part-way:** run `npm run prisma:migrate:status` against the database. A migration recorded as failed blocks `migrate deploy`. After you have cleaned up what it half-applied by hand, mark it with `npx prisma migrate resolve --rolled-back <migration_name>`, then fix the SQL in a **new** migration (never edit an applied file) and redeploy.
4. **A migration applied and is wrong:** write a new forward migration that corrects it. Additive objects (a table, a nullable column) can stay unused; leave them.
5. **Data was lost or corrupted:** restore from the database backup. The backup and restore steps depend on the hosting account: see `docs/DEPLOYMENT_OWNER_STEPS.md` (backup credentials, `backup.sh`) and the Supabase project's own backup settings. This repository cannot verify what backups exist. **Owner to confirm** the backup schedule and run one restore test before launch.
6. **Check after any rollback:** `npm run prisma:migrate:check` reports no drift between the database and `prisma/`, `/health/ready` passes, the worker is healthy, and `sync-health` for a test store is clean.

Destructive or incompatible schema changes are never shipped by the automatic path: disable auto-deploy first and plan a maintenance window (`docs/AZURE_AUTO_DEPLOY.md` §8).

## Incident response

**Roles.** One person leads and decides; one person does the technical work; the lead tells merchants. For a solo operator these are the same person: write each step down as you do it.

**Severity.**
- **1.** Wrong or leaked data, another store's data visible, privacy redaction not working, the worker cannot drain, or the API is down for everyone.
- **2.** One integration is failing for many stores, or a core screen is wrong for some stores.
- **3.** One store or one feature, with a workaround.

**First ten minutes.**
1. Confirm: `GET /health/live` and `GET /health/ready` on the API host; worker health ([Sync repair](#sync-repair) step 3); recent errors in Sentry.
2. Contain: for a bad release, pause auto-deploy and activate the previous revision ([Migration rollback](#migration-rollback)). For a bad flag-guarded path, switch the store feature flag off (`PUT /v1/stores/:storeId/feature-flags/:flag`; every change is audited). For a provider writing where it should not, disconnect that provider for the affected store.
3. Stop merchant testing if any condition in `docs/V1_PRODUCTION_ROLLOUT_RUNBOOK.md` §12 applies: commerce truth materially wrong, privacy redaction resurrecting data or erasing another tenant, denied consent persisting behavioural data, collector credentials leaking, the worker unable to drain, or a provider write outside an authorised action.
4. Preserve evidence: the failing request's time and store id, `SyncRun` rows, Sentry events. Do not keep customer secrets or raw collector credentials.

**Tell merchants** (severity 1 and 2): what is affected, what is not, what you are doing, when you will next update. Never say data is correct until you have checked it. Use plain words; no internal names.

**Afterwards.** Within two days write what happened, the cause, what was done, what would have caught it sooner, and one change that prevents a repeat. Add a test for the cause. The audit history for the affected store (`GET /v1/stores/:storeId/audit`) shows who changed what and when, if a change caused it.

**Privacy incidents** (another tenant's data exposed, credentials leaked): treat as severity 1; rotate the exposed secret first; check `AuditEntry` and logs for the affected store; tell the affected merchants without delay. Whether a legal notification duty applies is a decision for the owner.
