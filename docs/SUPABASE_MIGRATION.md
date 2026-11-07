# Metrico Supabase backup and migration

Use a new project and restore the existing database rather than starting empty. A complete
application restore preserves store IDs, Shopify installations, encrypted provider credentials,
subscriptions, orders, storefront data, conversion deduplication, pending work and Prisma history.

## Verified source, 7 November 2026

- Project: `Shopify`, reference `sposmttjvlyvseakmpxj`, region `eu-west-1`.
- PostgreSQL: 17.6.
- Supabase Auth users: 0. Storage buckets/objects: 0. Edge Functions: 0. Vault secrets: 0.
- Metrico authentication uses its own public-schema tables; do not confuse these with `auth.users`.
- Extensions: plpgsql, pg_stat_statements, uuid-ossp, pgcrypto, supabase_vault.
- Raw `ExternalPayload` diagnostics are separate from the durable `WebhookDelivery` inbox.
- `InventorySnapshot` supports stock-history reporting. Preserve it in the backup.

Recheck empty services before the final backup if the project has changed since this inspection.
SQL dumps do not contain Storage file bytes, Edge Function source/secrets or platform settings.
If any such resources have since been added, migrate them separately using the official guide.

## 1. Prepare an empty target and your computer

Create a new Supabase project in the intended organization, preferably on PostgreSQL 17 and in
the same region. Wait until it is healthy. Keep its database empty: do not run Prisma migrations
or start Metrico against it before restoring.

Install and start Docker Desktop. Install PostgreSQL 17 client tools and add the `bin` directory
to PATH, then confirm `psql --version`. Node/npm must also be installed.

In each project's **Connect** dialog, copy its **session pooler** connection string on port 5432.
Use the exact host and username supplied by the dialog. Direct connection is also suitable if
your network supports its IP address family. Avoid the transaction pooler on port 6543 for
backup/restore. Replace the password placeholder, URL-encoding special password characters.
Do not reset the source password unless necessary: doing so can break the running backend.

The commands below use PowerShell and the verified Supabase CLI version 3.0.0. That CLI uses
`--remote=<URL>`; older releases use `--db-url`, so do not mix command versions.

```powershell
New-Item -ItemType Directory -Path metrico-db-migration
Set-Location metrico-db-migration
npx --yes supabase@3.0.0 db dump --help
psql --version
$oldDbUrl = Read-Host 'Paste OLD session-pooler connection string'
$newDbUrl = Read-Host 'Paste NEW session-pooler connection string'
```

Use a private folder outside the Git checkout. These files contain credentials and merchant data.

## 2. Freeze writes for the final backup

First ensure the new project and tools are ready. Then stop all Azure Metrico API/worker replicas,
including any other jobs that can write to the source database. Do not acknowledge new webhooks
while their inbox is stopped; temporary unavailable responses allow provider retries. Keep the
outage brief and check webhook recovery afterward. There is no unlimited retry guarantee.

Keep both source and target application writers stopped until row counts have been compared.
This also stops conversion sends while their deduplication and delivery records are copied.

For a rehearsal, you may export and restore without downtime, but take a new frozen backup for
the real cutover. Do not cut over using a stale rehearsal snapshot.

## 3. Export roles, schema and data

Run one command at a time and stop if any exits with an error:

```powershell
npx --yes supabase@3.0.0 db dump --remote="$oldDbUrl" --role-only -f roles.sql
npx --yes supabase@3.0.0 db dump --remote="$oldDbUrl" -f schema.sql
npx --yes supabase@3.0.0 db dump --remote="$oldDbUrl" --data-only --use-copy -x storage.buckets_vectors -x storage.vector_indexes -f data.sql
Get-Item roles.sql, schema.sql, data.sql
Get-FileHash roles.sql, schema.sql, data.sql -Algorithm SHA256
```

`roles.sql` may be small when there are no custom roles. `schema.sql` and `data.sql` must be nonempty.
Check that `data.sql` contains `COPY public."_prisma_migrations"` and your Metrico tables. Prisma
history is in `public._prisma_migrations` and must travel with the application data. If a separate
`supabase_migrations` schema exists, export its schema/data separately as described in the official
guide; it is not the same history as Prisma.

Use the count script in this PR to record exact counts for every public table:

```powershell
psql --no-psqlrc --dbname "$oldDbUrl" --csv --tuples-only --variable ON_ERROR_STOP=1 --file C:\path\to\Metrico-backend\scripts\migration-row-counts.sql --output before.csv
```

Keep an encrypted second copy of the SQL files and hashes before making the target live. A
logical backup is proven by a successful restore and comparison, not by the filenames alone.

## 4. Restore into the empty target

Check the target's Extensions page and enable source extensions that are missing. Use the
Supabase CLI's filtered exports rather than an unfiltered full-cluster pg_dump, which includes
managed objects and can cause ownership errors. Do not initialize application tables first.

```powershell
psql --no-psqlrc --dbname "$newDbUrl" --single-transaction --variable ON_ERROR_STOP=1 --file roles.sql --file schema.sql --command 'SET session_replication_role = replica' --file data.sql --command 'SET session_replication_role = origin'
```

The transaction and `ON_ERROR_STOP` make a failed restore roll back rather than leaving a
partially imported application. Resolve errors before retrying. In particular, the official
guide documents reserved `supabase_admin` ownership and `cli_login_postgres` role-grant issues;
make only the specific corrections for the reported error, rather than ignoring all failures.
Custom login-role passwords are not exported and must be set separately if you use such roles.

Supabase Vault secrets would also require copying the encryption root key. There were none in
the inspected source; Metrico's provider credentials use the application key described below.

## 5. Compare before starting Metrico

```powershell
psql --no-psqlrc --dbname "$newDbUrl" --csv --tuples-only --variable ON_ERROR_STOP=1 --file C:\path\to\Metrico-backend\scripts\migration-row-counts.sql --output after.csv
Compare-Object (Get-Content before.csv) (Get-Content after.csv)
```

No output from `Compare-Object` means counts match. Investigate differences before continuing.
Confirm the schema includes application functions/triggers, RLS policies and the worker-signal
and report-cache tables added by PR #206. Do not recreate the database from only `schema.prisma`:
that would miss SQL functions/triggers and existing data.

## 6. Switch Azure database settings

Update every running API/worker deployment and any scheduled-job/CI secret that uses the old DB:

| Setting | Action |
| --- | --- |
| `DATABASE_URL` | Replace with the new runtime connection URL, preserving required connection options. |
| `MIGRATION_DATABASE_URL` | If set, replace with the new direct/session URL. Otherwise migrations use `DATABASE_URL`. |
| `DATABASE_LISTENER_URL` | If set, replace with the new direct/session URL on 5432. It must support LISTEN/NOTIFY. |
| `TOKEN_ENCRYPTION_KEY` | Keep exactly the current value; restored provider credentials require it. |
| `JWT_ACCESS_SECRET` and other application signing/encryption keys | Keep current values for session/token continuity. |
| Supabase URL/API keys | Replace only where explicitly configured; new projects have new API identities. |
| Shopify client ID/secret, TikTok credentials, Redis, Sentry | Keep current values. |

Do not regenerate `TOKEN_ENCRYPTION_KEY`. A database restore alone cannot decrypt credentials
if the application encryption key has changed. Domain/OAuth callback URLs can remain the same
when the public Metrico API domain stays unchanged.

Start the backend against the new project. Its entrypoint runs `prisma migrate deploy` first;
the restored migration table ensures already-applied migrations are not recreated. Observe
startup and worker logs and verify `/health` plus the application's worker-health check.

## 7. Check the application and keep a rollback window

- Open Metrico inside Shopify and confirm the same store, billing plan, products and orders.
- Perform one manual Sync; confirm it completes and current stock is correct.
- Confirm a new webhook is received and processed, and LISTEN/NOTIFY workers wake up.
- Confirm existing conversion states/deduplication survived; use the existing test interface for
  any event-send checks rather than resending historical real orders.
- Verify raw diagnostic logging is off and the seven-day cleanup preserves operational queues.
- Watch the new project's traffic after ordinary use; an old project's accumulated quota is not
  reset by deleting rows or switching connection strings.

Keep the old project intact until the new project has passed these checks and a backup exists.
Before any rollback, stop the new writers. If the new database has accepted writes or sent
conversions, do not simply point back to the old snapshot: reconcile the new work and delivery
states first, or orders/events may be lost or sent twice.

## Diagnostic retention

`EXTERNAL_PAYLOAD_LOGGING_ENABLED=false` is the default and skips raw-copy database writes in
provider imports, ordinary Shopify OAuth and embedded provisioning. If enabled temporarily,
writes return only the inserted ID. Daily retention removes old copies in at most ten batches
of 1,000, entirely inside PostgreSQL. Both the response and its linked import must be over seven
days old; the import must be finished with no active queue key or lease. Webhook-linked copies,
unfinished imports and recent failures are preserved. `SyncRun`, webhook inboxes, conversions,
current inventory and inventory history are not deleted by this cleanup.

Deleting rows makes space reusable inside PostgreSQL; it does not guarantee that the dashboard's
physical relation-size number immediately falls. A fresh logical restore omits deleted rows and
rebuilds indexes. A blocking `VACUUM FULL` is unnecessary just to prepare this migration.

## References

- https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore
- https://supabase.com/docs/reference/cli/supabase-db-dump
- CLI flags checked locally with `npx --yes supabase@3.0.0 db dump --help`.
