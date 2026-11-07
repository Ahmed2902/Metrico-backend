# Metrico — Shopify Commerce Intelligence API

**Multi-tenant commerce and advertising-intelligence backend for Shopify merchants.**

Metrico unifies Shopify commerce records with observed advertising performance to help merchants understand product performance, margins, inventory and campaign decisions. This repository contains the Node.js/TypeScript API, PostgreSQL/Prisma data layer, Shopify integrations, background processing and read-only analytical contracts. The merchant interface lives in the [Metrico frontend](https://github.com/Ahmed2902/metrico-frontend).

[Product website](https://metrico.live) · [Architecture rules](./ARCHITECTURE.md) · [Developer guide](./PROJECT_GUIDE.md) · [Demo mode design](./docs/DEMO_DATA_MODE.md)

> **Repository visibility:** Private. Its GitHub link is accessible only to collaborators; share the public product website in a public portfolio instead.

## Technical highlights

- **Shopify commerce source of truth:** catalog, products/variants, orders, refunds, inventory and store operations.
- **Merchant isolation:** store memberships, role authorization and tenant-scoped data queries.
- **Marketing intelligence:** observed provider data and Product × Ads evidence are kept distinct from Shopify revenue; reporting is not presented as causal incrementality.
- **TikTok campaign demo:** deterministic, read-only simulated campaigns joined to an authorized store's real Shopify product and variant identities, with explicit demo labeling.
- **Operational engineering:** provider integrations, webhooks, asynchronous work, Prisma migrations, automated tests and Azure container deployment.
- **Technology:** Node.js 22, TypeScript, Express, PostgreSQL, Prisma, PGlite for demo isolation, Zod, Vitest, Docker and GitHub Actions.

## Architecture overview

```mermaid
flowchart LR
    Shopify["Shopify Admin API + webhooks"] --> Integration["Sync / webhook ingestion"]
    TikTok["TikTok advertising integration"] --> Provider["Provider data adapter"]
    Integration --> API["Express API + authorization"]
    Provider --> API
    Client["Metrico Next.js frontend"] --> API
    API --> Core["Commerce + intelligence services"]
    Core --> DB[("PostgreSQL / Prisma")]
    Core --> Workers["Async jobs / reconciliation"]
    API -. authenticated read-only demo .-> Demo[("Isolated PGlite dataset")]
    Demo --> Intelligence["Existing analytics logic"]
```

The diagram is conceptual. Production data flows, supported providers, and review-mode feature visibility evolve independently; use the implementation and linked docs as the source of truth.

## Key engineering decisions

1. **Revenue integrity:** commerce revenue and refunds originate in Shopify, while provider-reported advertising attribution remains labeled separately.
2. **Trusted identity:** authorization derives from verified user/store membership, not arbitrary store IDs from client input.
3. **Readable layering:** thin routes and controllers, service-owned business rules, repositories for persistence and explicit provider boundaries.
4. **Honest demo data:** isolated per-request PGlite reads, no writes to real merchant tables, no event delivery and no billing changes.
5. **Review readiness:** Shopify authorization, webhook/privacy flows, diagnostics and deployment checks are tracked in `docs/`.

## Local development

Use **Node.js 22**, Docker for local PostgreSQL when needed, and the project-provided `.env.example`:

```bash
npm ci
cp .env.example .env
npm run db:up
npm run prisma:migrate:deploy
npm run prisma:generate
npm run dev
```

Populate your local `.env` with non-production credentials. Do not commit secrets.

```bash
npm run lint
npm run typecheck
npm run test
```

See `docs/` for API/provider validation and [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the current layering/security contract. Metrico is under active development; features in historical design docs may not be enabled in the current merchant UI.

**Developer:** [Ahmed Abdelrahman](https://github.com/Ahmed2902)


## Sync-driven reporting and workers

Raw provider-response debugging is disabled by default (`EXTERNAL_PAYLOAD_LOGGING_ENABLED=false`).
Daily retention prunes completed-import diagnostics older than seven days, preserving copies
linked to webhooks, unfinished syncs or active leases. Debug writes return only the ID, avoiding JSON
round trips. Webhook inboxes, sync progress,
conversion deduplication, normalized catalog/order data and inventory history remain operational.
See [`docs/SUPABASE_MIGRATION.md`](./docs/SUPABASE_MIGRATION.md) for backup, restore and cutover steps.

Shopify and advertising imports run on connection, the existing manual Sync action, and every
24 hours. Shopify webhooks reconcile only the affected resource into the existing local dataset.
Report reads never initiate provider imports. TikTok report notifications do not trigger extra
report imports. Failed scheduled imports wait for the next daily attempt.

Analytics results are persisted by store, report key and source-data revision. Unchanged syncs,
duplicate webhooks, timestamp-only writes, process restarts and `fresh=true` report requests do not
expire those results. Changed canonical data invalidates only the affected store. Inventory history
is summarized inside PostgreSQL rather than downloading raw snapshots for each evaluation.

Workers use durable database signals and PostgreSQL LISTEN/NOTIFY instead of recurring queue polls.
They drain known work, retain explicit retry/lease deadlines, and recover queues at startup/reconnect.
Daily reconciliation, billing reconciliation and privacy retention remain scheduled; analytics has
no recurring evaluation worker. Incoming webhooks and server-side conversion delivery remain active.

The notification connection requires a direct or session-mode PostgreSQL endpoint. For Supabase's
shared transaction pooler on port 6543, the worker automatically uses its session endpoint on 5432
with the same credentials. Set `DATABASE_LISTENER_URL` when a different session/direct endpoint is
needed. Each worker process reserves one additional database connection; the pool-budget check
includes it. Apply committed Prisma migrations before starting the new worker code.

