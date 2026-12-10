# Metrico backend

Multi-tenant commerce and ad-intelligence API for Shopify merchants. Node 22, TypeScript (ESM), Express 5, Prisma 7 + PostgreSQL, Zod 4, Vitest. GitHub: `Ahmed2902/ShopifyBackend` (Linear calls it `Metrico-backend`; same repo).

## Commands

| Task | Command |
| --- | --- |
| Install | `npm ci` |
| Dev (API + workers / API / worker) | `npm run dev` / `npm run dev:api` / `npm run dev:worker` |
| Build / typecheck / lint | `npm run build` / `npm run typecheck` / `npm run lint` |
| Tests | `npm run test` (one file: `npx --no-install vitest run tests/...`) |
| Full local gate | `npm run ci` |
| Local Postgres | `npm run db:up`, then `npm run prisma:migrate:deploy` |
| Prisma | `npm run prisma:validate`, `prisma:generate`, `prisma:migrate:status`, `prisma:migrate:check` |

DB-backed tests run only with `RUN_DB_TESTS=true`. `prisma.config.ts` reads `.env`, so before any migration or DB test confirm `DATABASE_URL` / `MIGRATION_DATABASE_URL` point to a local or test database. No rollback script exists; never substitute `migrate reset` or `db push`.

Local `npm run lint` (and therefore `npm run ci`) also scans untracked build output in `.shopify/` and `extensions/*/dist/`. Errors there are not from source changes; report them separately and lint the touched paths with `npx --no-install eslint <paths>`.

## Architecture

- Entry points: `src/server.ts` (API + workers), `src/api.ts`, `src/worker.ts`, `src/workers.ts`; HTTP pipeline `src/app.ts`; all routers `src/routes.ts`.
- Features live in `src/modules/<feature>/` as `routes → controller → service → repository`, with `*.schema.ts` (Zod). `ARCHITECTURE.md` is the layering and security contract. `PROJECT_GUIDE.md` is partly outdated (it predates most modules).
- Tenancy: `Store` is the tenant. `requireAuth` → `requireStoreMembership` → `requireRole`; repositories still filter by trusted `storeId`.
- Webhooks: verify HMAC on the raw body, persist durably, acknowledge, process async. Raw-body paths are listed in `src/app.ts`.
- Providers: `shopify/`, `meta/`, `tiktok/`, `google-ads/`; cross-provider reads in `advertising/`. No Bosta/courier module exists yet.
- Money and demand logic: `analytics/analytics.metrics.ts`, `analytics/commerce-analytics.*`, `analytics/dashboard.read.repository.ts`, `shopify/order/`, `commerce/commerce.engine.ts`, `intelligence/intelligence.metrics.ts`. Extend these; no parallel analytics engine. Read `src/modules/analytics/README.md` first.
- Analytics reads never trigger provider imports.
- Demo mode (`modules/demo/`) is read-only on an isolated PGlite dataset (`docs/DEMO_DATA_MODE.md`).

## Database

- Schema is split: `prisma/schema.prisma` + `prisma/models/*.prisma`; migrations in `prisma/migrations/`. Do not edit committed migrations. Never hand-edit `src/generated/`.
- CI requires every new application table to enable RLS and revoke `anon`/`authenticated` grants.
- Graphify does not parse `.prisma` files. For model or field impact, also grep the client delegate (`.orderLineItem.`), relation names in `select`/`include`, raw SQL `"ModelName"`, migrations and `modules/demo/`.

## Conventions

Prettier (`.prettierrc.json`) and ESLint flat config. Tests mirror source under `tests/`. Prefer the smallest explicit design; no `*.module.ts` containers or speculative abstractions.

## Mandatory engineering rules

- Follow the locked decisions and acceptance criteria in Linear. Never change a locked product decision without Ahmed's explicit approval. If sources contradict each other, stop and report; do not pick a winner.
- Inspect current source before trusting an issue's file paths or implementation pointers.
- Shopify is the source of truth for Shopify order and inventory fields. Bosta is the source of truth for shipment status when connected.
- Preserve the agreed revenue-recognition rules. Keep Assumed revenue distinct from courier-confirmed revenue. Shopify fulfillment status is not delivery proof.
- Never reimplement canonical financial calculations in the frontend.
- Missing, stale or unverified information is shown as Unknown or Unverified. Never fabricate it or turn it into 0.
- Preserve tenant isolation and server-side authorization. Validate all external input and webhook signatures.
- Never use production credentials as test credentials. Never log secrets, tokens or customer data.
- Do not reactivate or restore the intentionally inactive Supabase Shopify project.
- Do not add Meta Graph API role-invitation writes. Meta uses the approved manual Tester beta workflow until the required business and platform approvals exist. A tax ID alone does not prove Meta approval.
- Do not commit, push, merge, approve pull requests or deploy without Ahmed asking for that specific action.

## Product facts that change code (from the Linear agent brief)

Read the brief before any AHM issue: "START HERE — Metrico Purchase Optimization Agent Brief" (project *Architecture & First Vertical Slice Validation*). Exact rule wording lives in "Stable Rule IDs — Traceability Index". These are summaries; Linear wins.

- Build order: Phase 1 Shopify + read-only ad spend; Phase 2 Bosta/courier; Phase 3 full analytics and attribution; Phase 4 reports, roles, billing, cutover. Do not build a later phase early.
- No courier connected: eligible orders are Assumed at order creation (REV-02). Courier connected without a verified matched shipment: new orders are Pending/Unverified; already-Assumed orders stay Assumed.
- Order existence, demand eligibility, payment state, revenue state and delivery state are separate concepts. Never collapse them into one paid-order flag.
- Store IANA timezone governs days and reporting weeks (Sunday–Saturday). Scheduled daily syncs run at 03:00 store time. Store instants in UTC.
- Behaviour changes ship behind a default-off feature flag once the flag system exists (AHM-69). Parent/tracking issues are not implemented directly.

## Working in this repository

- Non-trivial Linear issue: use the `metrico-implementation` skill.
- Agents (`.claude/agents/`): `architect` (plan, read-only), `backend-engineer`, `frontend-engineer`, `qa-reviewer` (read-only), `security-reviewer` (read-only). Run agents in parallel only for independent work.
- Repository rules override plugin skills. Superpowers skills that commit, create branches or worktrees, merge, push or open PRs must stop and ask; skip the commit steps in written plans.
- `/code-review` reviews the local diff. The `code-review` plugin works on GitHub PRs and needs `gh`; never post comments without approval. Neither replaces tests or `qa-reviewer`.
- Before using unfamiliar or version-sensitive APIs, check current docs with Context7. Send only library questions, never source code, secrets or customer data.
- Linear is read-only here (`linear-readonly` MCP server). Draft status updates and comments in chat for Ahmed to post.
- The sibling repository is separate. Only the main session coordinates cross-repository changes.

## graphify

Local code graph in `graphify-out/` (git-ignored, never uploaded).

- For architecture, flow and impact questions, query the graph first (`graphify query "<question>"`, `graphify path "A" "B"`, `graphify affected "X"`, `graphify explain "X"`, or the `graphify` MCP tools), then confirm in source. A graph hit is a lead, not proof.
- After changing code, run `graphify update .` (local AST only).
- Rebuild from scratch: `graphify extract . --code-only`. Do not run a full `/graphify .` build without approval: it sends documents to the model. Do not use Graphify Cloud.
- The graph reflects the files on disk when built. It does not link the frontend to the backend: trace HTTP calls by route string.
